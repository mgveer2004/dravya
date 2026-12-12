import { randomUUID } from "node:crypto";
import {
  countUnanswered,
  DID_NOT_GET_ANSWER_OPTION,
  DOORSTEP_RADIUS_METERS,
  isDidNotGetAnswer,
  SECTION_A_QUESTION_COUNT,
  SYNC_ERROR_CODES,
  SyncBatchEnvelopeSchema,
  SyncItemSchema,
  type Role,
  type SyncErrorCode,
  type SyncItem,
  type SyncItemOf,
  type SyncItemResult,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { perUserRateLimiter, type Limit } from "../middleware/rate-limit.ts";
import { readPublication } from "../realtime/queries.ts";
import { markEffects, newEffects, restoreEffects, type FieldEffects, type LivePublisher } from "../realtime/types.ts";
import { answerJointCard } from "./joint-visits.ts";
import { createJointCardsForStop, FieldReject, failureOf, haversineMeters, refreshStops } from "./field-common.ts";

/** POST /api/sync/batch budget per user (security standard: 30 req / min). */
export const SYNC_BATCH_LIMIT: Limit = { limit: 30, windowMs: 60_000 };

export type SyncDeps = { sessions: Sessions; batchLimit?: Limit; publisher?: LivePublisher };

const FIELD_ROLES: readonly Role[] = ["MR", "ASM"];

/** A sharp Sniper Ping may differ from the device-measured distance by float / pin rounding only. */
const DOORSTEP_TOLERANCE_METERS = 1;

type Outcome = { ok: true } | { ok: false; code: SyncErrorCode; retryable: boolean };
const ACCEPTED: Outcome = { ok: true };

/** `effects` collects what the live map must hear about once (and only if) the transaction commits. */
type Ctx = { client: DbClient; userId: string; role: Role; effects: FieldEffects };

/** Which roles may submit which event. Everything not listed is MR-only. */
const ALLOWED_ROLES: Partial<Record<SyncItem["event_type"], readonly Role[]>> = {
  JOINT_VISIT_ANSWER: ["ASM"],
  DLP_INCIDENT: ["MR", "ASM"],
  CONSENT_RECORD: ["MR", "ASM"],
};

/* -------------------------------------------------------------------------- */
/* Shared lookups                                                             */
/* -------------------------------------------------------------------------- */

type TargetRow = {
  id: string;
  route_plan_stop_id: string;
  route_plan_id: string;
  target_type: "DOCTOR" | "CHEMIST";
  doctor_id: string | null;
  chemist_id: string | null;
  status: string;
  origin: string;
  pin_latitude: number | null;
  pin_longitude: number | null;
  linked_chemists: number;
};

/** The caller's own target, locked for the rest of the item. Anything else is "not found" (no oracle). */
async function loadTarget(client: DbClient, targetId: string, mrUserId: string): Promise<TargetRow | null> {
  const { rows } = await client.query<TargetRow>(
    `SELECT t.id, t.route_plan_stop_id, s.route_plan_id, t.target_type::text AS target_type, t.doctor_id, t.chemist_id,
            t.status::text AS status, s.origin::text AS origin,
            COALESCE(d.latitude, c.latitude) AS pin_latitude, COALESCE(d.longitude, c.longitude) AS pin_longitude,
            (SELECT count(*)::int FROM public.doctor_chemist_links AS lnk
              JOIN public.chemists AS lc ON lc.id = lnk.chemist_id
              WHERE lnk.doctor_id = t.doctor_id AND lnk.status <> 'REJECTED' AND lc.status::text <> 'REJECTED') AS linked_chemists
     FROM public.route_stop_targets AS t
     JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
     JOIN public.route_plans AS p ON p.id = s.route_plan_id
     LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
     LEFT JOIN public.chemists AS c ON c.id = t.chemist_id
     WHERE t.id = $1 AND p.mr_user_id = $2
     FOR UPDATE OF t`,
    [targetId, mrUserId],
  );
  return rows[0] ?? null;
}

async function visitExists(client: DbClient, clientUuid: string): Promise<boolean> {
  const { rows } = await client.query("SELECT 1 FROM public.visits WHERE client_uuid = $1", [clientUuid]);
  return rows.length > 0;
}

/* -------------------------------------------------------------------------- */
/* Closing a target (visit insert + target / stop roll-up + joint card)       */
/* -------------------------------------------------------------------------- */

type VisitFields = {
  status: "ON_SITE" | "SUBMITTED_VIA_WATERMARK" | "DID_NOT_MEET" | "MR_DIVERTED" | "LEFT_WITHOUT_SUBMIT" | "EOD_AUTO_DIVERT";
  met: boolean | null;
  didNotMeetReason: string | null;
  divertReason: string | null;
  arrivedAt: string | null;
  dwellCompletedAt: string | null;
  timeOnSiteSeconds: number | null;
  sniper: { latitude: number; longitude: number; accuracy_meters: number; distance_meters: number | null } | null;
  watermark: { latitude: number; longitude: number; accuracy_meters: number; captured_at: string } | null;
  pobLines: unknown;
};

const EMPTY_FIELDS: Omit<VisitFields, "status"> = {
  met: null,
  didNotMeetReason: null,
  divertReason: null,
  arrivedAt: null,
  dwellCompletedAt: null,
  timeOnSiteSeconds: null,
  sniper: null,
  watermark: null,
  pobLines: null,
};

/**
 * Inserts the target's single closing visit (idempotent on client_uuid), finishes the target, rolls the stop
 * status up and, on a Joint Visit Day, lets the stop's completed pins raise their bell card. Returns the new
 * visit id, or null when the visit already existed (a replay): then nothing else is touched.
 */
async function closeTarget(
  ctx: Ctx,
  target: TargetRow,
  clientUuid: string,
  occurredAt: string,
  fields: VisitFields,
): Promise<string | null> {
  const { client } = ctx;
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.visits
       (client_uuid, mr_user_id, route_plan_id, route_plan_stop_id, route_stop_target_id, target_type, doctor_id,
        chemist_id, status, met, did_not_meet_reason, divert_reason, arrived_at, dwell_completed_at, occurred_at,
        time_on_site_seconds, sniper_latitude, sniper_longitude, sniper_accuracy_meters, sniper_distance_meters,
        watermark_latitude, watermark_longitude, watermark_accuracy_meters, watermark_captured_at, pob_lines)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::public.target_type, $7::uuid, $8::uuid,
             $9::public.visit_status, $10::boolean, $11::text, $12::text, $13::timestamptz, $14::timestamptz,
             $15::timestamptz, $16::integer, $17::double precision, $18::double precision, $19::real, $20::real,
             $21::double precision, $22::double precision, $23::real, $24::timestamptz, $25::jsonb)
     ON CONFLICT (client_uuid) DO NOTHING
     RETURNING id`,
    [
      clientUuid, ctx.userId, target.route_plan_id, target.route_plan_stop_id, target.id, target.target_type,
      target.doctor_id, target.chemist_id, fields.status, fields.met, fields.didNotMeetReason, fields.divertReason,
      fields.arrivedAt, fields.dwellCompletedAt, occurredAt, fields.timeOnSiteSeconds,
      fields.sniper?.latitude ?? null, fields.sniper?.longitude ?? null, fields.sniper?.accuracy_meters ?? null,
      fields.sniper?.distance_meters ?? null,
      fields.watermark?.latitude ?? null, fields.watermark?.longitude ?? null,
      fields.watermark?.accuracy_meters ?? null, fields.watermark?.captured_at ?? null,
      fields.pobLines === null ? null : JSON.stringify(fields.pobLines),
    ],
  );
  const visitId = rows[0]?.id;
  if (!visitId) return null;

  await client.query(
    `UPDATE public.route_stop_targets
     SET status = $2::public.visit_status, finished_at = $3::timestamptz, updated_at = now()
     WHERE id = $1 AND status = 'PLANNED'`,
    [target.id, fields.status, occurredAt],
  );
  await refreshStops(client, [target.route_plan_stop_id], fields.arrivedAt);
  ctx.effects.liveTouched = true; // a stop may have become ARRIVED / COMPLETED, which moves the AT_STOP tag
  await createJointCardsForStop(
    client,
    { routePlanId: target.route_plan_id, stopId: target.route_plan_stop_id, mrUserId: ctx.userId },
    (card) => ctx.effects.cards.push(card),
  );
  return visitId;
}

/* -------------------------------------------------------------------------- */
/* VISIT_SUBMISSION                                                           */
/* -------------------------------------------------------------------------- */

type SnapshotQuestion = { question_key: string; question_bank_id: string | null };

function snapshotQuestions(snapshot: unknown): Map<string, SnapshotQuestion> {
  const questions = new Map<string, SnapshotQuestion>();
  if (!Array.isArray(snapshot)) return questions;
  for (const entry of snapshot as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { question_key: key, question_bank_id: bankId } = entry as { question_key?: unknown; question_bank_id?: unknown };
    if (typeof key === "string") {
      questions.set(key, { question_key: key, question_bank_id: typeof bankId === "string" ? bankId : null });
    }
  }
  return questions;
}

async function handleVisitSubmission(ctx: Ctx, item: SyncItemOf<"VISIT_SUBMISSION">): Promise<Outcome> {
  const { client } = ctx;
  const p = item.payload;

  if (await visitExists(client, item.client_uuid)) return ACCEPTED;

  const target = await loadTarget(client, p.route_stop_target_id, ctx.userId);
  if (!target) throw new FieldReject("NOT_FOUND");
  if (target.status !== "PLANNED") throw new FieldReject("TARGET_ALREADY_CLOSED");

  // Sniper Ping: the server recomputes the distance from the pin; a sharp fix far from the pin always blocks.
  let sniperDistance: number | null = p.sniper_fix?.distance_meters ?? null;
  if (p.sniper_fix && target.pin_latitude !== null && target.pin_longitude !== null) {
    sniperDistance = haversineMeters(p.sniper_fix.latitude, p.sniper_fix.longitude, target.pin_latitude, target.pin_longitude);
    if (p.sniper_fix.accuracy_meters <= 20 && sniperDistance > DOORSTEP_RADIUS_METERS + DOORSTEP_TOLERANCE_METERS) {
      throw new FieldReject("SNIPER_TOO_FAR");
    }
  }

  // Section B (Shelf Stock Check): Chemists and Dispensing Doctors (no linked chemist) only.
  const stockChecks = p.stock_checks ?? [];
  if (stockChecks.length > 0 && target.target_type === "DOCTOR" && target.linked_chemists > 0) {
    throw new FieldReject("STOCK_CHECK_NOT_ALLOWED");
  }

  // Section A: the frozen form decides which questions exist; "Did not get answer" 5/5 is a hard block.
  const answers = p.answers;
  if (p.met && countUnanswered(answers) >= SECTION_A_QUESTION_COUNT) throw new FieldReject("ALL_QUESTIONS_UNANSWERED");

  const { rows: forms } = await client.query<{ id: string; status: string; questions_snapshot: unknown }>(
    `SELECT id, status::text AS status, questions_snapshot
     FROM public.questionnaire_instances
     WHERE route_plan_stop_id = $1 AND doctor_id IS NOT DISTINCT FROM $2::uuid AND chemist_id IS NOT DISTINCT FROM $3::uuid
     FOR UPDATE`,
    [target.route_plan_stop_id, target.doctor_id, target.chemist_id],
  );
  const form = forms[0];
  if (p.questionnaire_instance_id && form && form.id !== p.questionnaire_instance_id) {
    throw new FieldReject("QUESTIONNAIRE_MISMATCH");
  }
  if (form && form.status !== "PENDING") throw new FieldReject("QUESTIONNAIRE_MISMATCH");
  if (!form && (answers.length > 0 || p.general_note !== undefined)) throw new FieldReject("QUESTIONNAIRE_MISMATCH");
  const questions = snapshotQuestions(form?.questions_snapshot);
  if (answers.some((a) => !questions.has(a.question_key))) throw new FieldReject("QUESTIONNAIRE_MISMATCH");

  const visitId = await closeTarget(ctx, target, item.client_uuid, item.occurred_at, {
    ...EMPTY_FIELDS,
    status: p.status,
    met: p.met,
    didNotMeetReason: p.did_not_meet_reason ?? null,
    arrivedAt: p.arrived_at ?? null,
    dwellCompletedAt: p.dwell_completed_at ?? null,
    timeOnSiteSeconds: p.time_on_site_seconds ?? null,
    sniper: p.sniper_fix
      ? { latitude: p.sniper_fix.latitude, longitude: p.sniper_fix.longitude, accuracy_meters: p.sniper_fix.accuracy_meters, distance_meters: sniperDistance }
      : null,
    watermark: p.watermark_fix ?? null,
    pobLines: p.pob_lines ?? null,
  });
  if (visitId === null) return ACCEPTED; // replay: already recorded, never counted twice

  if (form) {
    if (answers.length > 0) {
      await client.query(
        `INSERT INTO public.questionnaire_response_items
           (instance_id, question_bank_id, snapshot_question_key, selected_value, value_text, answered_at)
         SELECT $1::uuid, u.question_bank_id, u.question_key, u.selected_value::jsonb, u.value_text, u.answered_at
         FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::timestamptz[])
           AS u(question_bank_id, question_key, selected_value, value_text, answered_at)
         ON CONFLICT ON CONSTRAINT questionnaire_response_items_instance_key DO NOTHING`,
        [
          form.id,
          answers.map((a) => questions.get(a.question_key)?.question_bank_id ?? null),
          answers.map((a) => a.question_key),
          answers.map((a) => JSON.stringify(isDidNotGetAnswer(a) ? [DID_NOT_GET_ANSWER_OPTION] : a.selected_value)),
          answers.map((a) => a.value_text ?? null),
          answers.map((a) => a.answered_at),
        ],
      );
    }
    // A met visit submits the form; DID_NOT_MEET only links it (the form stays PENDING and is never answered).
    await client.query(
      `UPDATE public.questionnaire_instances
       SET visit_id = $2::uuid,
           general_note = $3::text,
           status = (CASE WHEN $4::boolean THEN 'SUBMITTED' ELSE status::text END)::public.questionnaire_status,
           submitted_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE submitted_at END
       WHERE id = $1`,
      [form.id, visitId, p.general_note ?? null, p.met, item.occurred_at],
    );
  }

  if (stockChecks.length > 0) {
    await client.query(
      `INSERT INTO public.visit_stock_checks (visit_id, doctor_id, chemist_id, product_id, quantity, occurred_at)
       SELECT $1::uuid, $2::uuid, $3::uuid, u.product_id, u.quantity, $4::timestamptz
       FROM unnest($5::uuid[], $6::integer[]) AS u(product_id, quantity)
       ON CONFLICT ON CONSTRAINT visit_stock_checks_visit_product_key DO NOTHING`,
      [visitId, target.doctor_id, target.chemist_id, item.occurred_at, stockChecks.map((s) => s.product_id), stockChecks.map((s) => s.quantity)],
    );
  }
  return ACCEPTED;
}

/* -------------------------------------------------------------------------- */
/* Diverts / left-without-submit / EOD auto-divert                             */
/* -------------------------------------------------------------------------- */

async function handleClosing(
  ctx: Ctx,
  item: SyncItemOf<"MR_DIVERTED" | "LEFT_WITHOUT_SUBMIT" | "EOD_AUTO_DIVERT">,
): Promise<Outcome> {
  const { client } = ctx;
  const targetId = item.payload.route_stop_target_id;

  if (await visitExists(client, item.client_uuid)) return ACCEPTED;

  const target = await loadTarget(client, targetId, ctx.userId);
  if (!target) throw new FieldReject("NOT_FOUND");
  if (target.status !== "PLANNED") {
    // An end-of-day sweep over a target the MR already worked is simply a no-op.
    if (item.event_type === "EOD_AUTO_DIVERT") return ACCEPTED;
    throw new FieldReject("TARGET_ALREADY_CLOSED");
  }

  const base = { ...EMPTY_FIELDS, status: item.event_type } as VisitFields;
  if (item.event_type === "MR_DIVERTED") {
    base.divertReason = item.payload.divert_reason;
  } else if (item.event_type === "LEFT_WITHOUT_SUBMIT") {
    base.arrivedAt = item.payload.arrived_at ?? null;
  }

  const visitId = await closeTarget(ctx, target, item.client_uuid, item.occurred_at, base);
  if (visitId === null) return ACCEPTED;

  if (item.event_type === "LEFT_WITHOUT_SUBMIT") {
    const p = item.payload;
    await insertAlert(ctx, {
      clientUuid: item.client_uuid,
      type: "RED_ALERT",
      target,
      distance: p.distance_meters ?? null,
      details: { arrived_at: p.arrived_at ?? null, departure_fix: p.departure_fix ?? null },
      occurredAt: item.occurred_at,
    });
  }
  return ACCEPTED;
}

/**
 * POST /api/routes/:id/end: closes every still-PLANNED target of the MR's route as EOD_AUTO_DIVERT (no Red Alert,
 * `total_visit_count` untouched). Server-generated client_uuids: End Route is one-way, so there is no replay.
 * Returns how many targets this call closed.
 */
export async function autoDivertOpenTargets(
  client: DbClient,
  mrUserId: string,
  routePlanId: string,
  occurredAt: string,
  effects: FieldEffects = newEffects(),
): Promise<number> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT t.id
     FROM public.route_stop_targets AS t
     JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
     WHERE s.route_plan_id = $1 AND t.status = 'PLANNED'
     ORDER BY s.sequence, t.created_at, t.id`,
    [routePlanId],
  );
  const ctx: Ctx = { client, userId: mrUserId, role: "MR", effects };
  let closed = 0;
  for (const row of rows) {
    const target = await loadTarget(client, row.id, mrUserId);
    if (!target || target.status !== "PLANNED") continue;
    const visitId = await closeTarget(ctx, target, randomUUID(), occurredAt, { ...EMPTY_FIELDS, status: "EOD_AUTO_DIVERT" });
    if (visitId !== null) closed += 1;
  }
  return closed;
}

/* -------------------------------------------------------------------------- */
/* Alerts (Red / Yellow / DLP)                                                */
/* -------------------------------------------------------------------------- */

async function insertAlert(
  ctx: Ctx,
  alert: {
    clientUuid: string;
    type: "RED_ALERT" | "YELLOW_ALERT" | "DLP_INCIDENT";
    target: Pick<TargetRow, "id" | "route_plan_stop_id" | "doctor_id" | "chemist_id"> | null;
    distance: number | null;
    details: Record<string, unknown>;
    occurredAt: string;
  },
): Promise<void> {
  // The id is generated here (no RETURNING) so a replayed client_uuid (rowCount 0) is never pushed twice.
  const id = randomUUID();
  const { rowCount } = await ctx.client.query(
    `INSERT INTO public.field_alerts
       (id, client_uuid, alert_type, subject_user_id, route_plan_stop_id, route_stop_target_id, doctor_id, chemist_id,
        distance_meters, details, occurred_at)
     VALUES ($11::uuid, $1::uuid, $2::public.field_alert_type, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid,
             $8::real, $9::jsonb, $10::timestamptz)
     ON CONFLICT (client_uuid) DO NOTHING`,
    [
      alert.clientUuid, alert.type, ctx.userId, alert.target?.route_plan_stop_id ?? null, alert.target?.id ?? null,
      alert.target?.doctor_id ?? null, alert.target?.chemist_id ?? null, alert.distance, JSON.stringify(alert.details),
      alert.occurredAt, id,
    ],
  );
  // DLP incidents are Senior Manager / CEO only and are never pushed live.
  if (rowCount === 1 && alert.type !== "DLP_INCIDENT") ctx.effects.alertIds.push(id);
}

async function handleYellowAlert(ctx: Ctx, item: SyncItemOf<"YELLOW_ALERT">): Promise<Outcome> {
  const p = item.payload;
  // No lock needed: a Yellow Alert never closes the target (the visit stays open).
  const { rows } = await ctx.client.query<TargetRow>(
    `SELECT t.id, t.route_plan_stop_id, s.route_plan_id, t.target_type::text AS target_type, t.doctor_id, t.chemist_id,
            t.status::text AS status, s.origin::text AS origin, NULL::double precision AS pin_latitude,
            NULL::double precision AS pin_longitude, 0 AS linked_chemists
     FROM public.route_stop_targets AS t
     JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
     JOIN public.route_plans AS p ON p.id = s.route_plan_id
     WHERE t.id = $1 AND p.mr_user_id = $2`,
    [p.route_stop_target_id, ctx.userId],
  );
  const target = rows[0];
  if (!target) throw new FieldReject("NOT_FOUND");
  await insertAlert(ctx, {
    clientUuid: item.client_uuid,
    type: "YELLOW_ALERT",
    target,
    distance: p.distance_meters ?? null,
    details: { gray_zone_started_at: p.gray_zone_started_at ?? null, fix: p.fix ?? null },
    occurredAt: item.occurred_at,
  });
  return ACCEPTED;
}

async function handleDlpIncident(ctx: Ctx, item: SyncItemOf<"DLP_INCIDENT">): Promise<Outcome> {
  const p = item.payload;
  let target: Pick<TargetRow, "id" | "route_plan_stop_id" | "doctor_id" | "chemist_id"> | null = null;
  if (p.route_stop_target_id) {
    const { rows } = await ctx.client.query<NonNullable<typeof target>>(
      "SELECT id, route_plan_stop_id, doctor_id, chemist_id FROM public.route_stop_targets WHERE id = $1",
      [p.route_stop_target_id],
    );
    target = rows[0] ?? null;
    if (!target) throw new FieldReject("NOT_FOUND");
  }
  await insertAlert(ctx, {
    clientUuid: item.client_uuid,
    type: "DLP_INCIDENT",
    target,
    distance: null,
    details: { incident_type: p.incident_type, screen_name: p.screen_name, app_version: p.app_version ?? null },
    occurredAt: item.occurred_at,
  });
  return ACCEPTED;
}

/* -------------------------------------------------------------------------- */
/* Consent, location, joint answer                                            */
/* -------------------------------------------------------------------------- */

async function handleConsent(ctx: Ctx, item: SyncItemOf<"CONSENT_RECORD">): Promise<Outcome> {
  const p = item.payload;
  await ctx.client.query(
    `INSERT INTO public.consent_records
       (client_uuid, target_type, doctor_id, chemist_id, consent_type, granted, notice_version, captured_by,
        occurred_at, evidence)
     VALUES ($1::uuid, $2::public.target_type, $3::uuid, $4::uuid, $5::public.consent_type, $6::boolean, $7::text,
             $8::uuid, $9::timestamptz, $10::jsonb)
     ON CONFLICT (client_uuid) DO NOTHING`,
    [
      item.client_uuid, p.target_type, p.doctor_id ?? null, p.chemist_id ?? null, p.consent_type, p.granted,
      p.notice_version, ctx.userId, item.occurred_at, JSON.stringify(p.evidence),
    ],
  );
  return ACCEPTED;
}

/**
 * `is_latest` is never written here: the 0011 AFTER INSERT trigger lets the newest device `occurred_at` win,
 * so an out-of-order offline batch cannot leave a stale position as the latest one.
 */
async function handleLocation(ctx: Ctx, item: SyncItemOf<"LOCATION_PING" | "LOCATION_HEARTBEAT">): Promise<Outcome> {
  const p = item.payload;
  const { rowCount } = await ctx.client.query(
    `INSERT INTO public.location_pings
       (client_uuid, mr_user_id, route_plan_id, ping_kind, latitude, longitude, accuracy_meters, battery_percent,
        network_status, platform, occurred_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::public.ping_kind, $5::double precision, $6::double precision,
             $7::real, $8::smallint, $9::text, $10::public.device_platform, $11::timestamptz)
     ON CONFLICT (client_uuid) DO NOTHING`,
    [
      item.client_uuid, ctx.userId, p.route_plan_id ?? null, item.event_type, p.latitude, p.longitude,
      p.accuracy_meters, p.battery_percent ?? null, p.network_status ?? null, p.platform, item.occurred_at,
    ],
  );
  if (rowCount === 1) ctx.effects.pingWritten = true; // a replay wrote nothing, so it moves no pin
  return ACCEPTED;
}

async function handleJointAnswer(ctx: Ctx, item: SyncItemOf<"JOINT_VISIT_ANSWER">): Promise<Outcome> {
  const p = item.payload;
  const result = await answerJointCard(ctx.client, {
    cardId: p.joint_visit_card_id,
    asmUserId: ctx.userId,
    clientUuid: item.client_uuid,
    answeredAt: item.occurred_at,
    answer: p.answer,
    coachingNote: p.coaching_note,
    snapshot: p.snapshot,
  });
  if (result.kind === "OK") return ACCEPTED;
  // The lazy EXPIRED stamp is kept; every other refusal rolls the item back (the card stays PENDING).
  if (!result.commit) throw new FieldReject(result.code, result.retryable);
  return { ok: false, code: result.code, retryable: result.retryable };
}

/* -------------------------------------------------------------------------- */
/* Dispatch                                                                   */
/* -------------------------------------------------------------------------- */

function dispatch(ctx: Ctx, item: SyncItem): Promise<Outcome> {
  switch (item.event_type) {
    case "VISIT_SUBMISSION":
      return handleVisitSubmission(ctx, item);
    case "MR_DIVERTED":
    case "LEFT_WITHOUT_SUBMIT":
    case "EOD_AUTO_DIVERT":
      return handleClosing(ctx, item);
    case "YELLOW_ALERT":
      return handleYellowAlert(ctx, item);
    case "JOINT_VISIT_ANSWER":
      return handleJointAnswer(ctx, item);
    case "DLP_INCIDENT":
      return handleDlpIncident(ctx, item);
    case "CONSENT_RECORD":
      return handleConsent(ctx, item);
    case "LOCATION_PING":
    case "LOCATION_HEARTBEAT":
      return handleLocation(ctx, item);
  }
}

const rejected = (client_uuid: string, error_code: SyncErrorCode, retryable = false): SyncItemResult => ({
  client_uuid,
  status: "REJECTED",
  error_code,
  retryable,
});

/** A schema failure carries its machine code in the message prefix (e.g. "ALL_QUESTIONS_UNANSWERED: ..."). */
function validationCode(issues: readonly { message: string }[]): SyncErrorCode {
  const named = SYNC_ERROR_CODES.find((code) => issues.some((issue) => issue.message.startsWith(`${code}:`)));
  return named ?? "VALIDATION_FAILED";
}

/**
 * One SAVEPOINT per item inside the caller's single transaction: an item that throws is rolled back alone
 * (its partial writes vanish) while everything accepted before and after it commits together.
 */
async function processItem(ctx: Ctx, raw: { client_uuid: string }): Promise<SyncItemResult> {
  const clientUuid = raw.client_uuid;
  const parsed = SyncItemSchema.safeParse(raw);
  if (!parsed.success) return rejected(clientUuid, validationCode(parsed.error.issues));

  const item = parsed.data;
  const allowed: readonly Role[] = ALLOWED_ROLES[item.event_type] ?? ["MR"];
  if (!allowed.includes(ctx.role)) return rejected(clientUuid, "FORBIDDEN");

  // Items run strictly one after another and each savepoint is released before the next, so one fixed name suffices.
  const mark = markEffects(ctx.effects);
  await ctx.client.query("SAVEPOINT sync_item");
  try {
    const outcome = await dispatch(ctx, item);
    await ctx.client.query("RELEASE SAVEPOINT sync_item");
    return outcome.ok ? { client_uuid: clientUuid, status: "ACCEPTED" } : rejected(clientUuid, outcome.code, outcome.retryable);
  } catch (err) {
    await ctx.client.query("ROLLBACK TO SAVEPOINT sync_item");
    await ctx.client.query("RELEASE SAVEPOINT sync_item");
    restoreEffects(ctx.effects, mark); // a rolled-back item must not leave phantom notifications behind
    const failure = failureOf(err);
    return rejected(clientUuid, failure.code, failure.retryable);
  }
}

export function syncRoutes(deps: SyncDeps): RouteSpec[] {
  const { sessions } = deps;

  const batch: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    // Only the envelope (1..100 items, distinct UUID client_uuids) can fail the whole request with a 400.
    const envelope = parseInput(SyncBatchEnvelopeSchema, req.body);

    const { results, effects, publication } = await sessions.withSession(userId, role, async (client) => {
      const effects = newEffects();
      const ctx: Ctx = { client, userId, role, effects };
      const out: SyncItemResult[] = [];
      for (const raw of envelope.items) {
        out.push(await processItem(ctx, raw));
      }
      // Read what the live map needs while the (about to commit) data is still visible to this very session.
      const wantsPosition = role === "MR" && (effects.pingWritten || effects.liveTouched);
      const publication =
        deps.publisher && (wantsPosition || effects.alertIds.length > 0)
          ? await readPublication(client, { mrUserId: wantsPosition ? userId : null, alertIds: effects.alertIds })
          : undefined;
      return { results: out, effects, publication };
    });

    // Post-commit only: a rolled-back batch never reaches the map.
    if (deps.publisher && (publication || effects.cards.length > 0)) {
      deps.publisher.publish({ position: publication?.position, alerts: publication?.alerts ?? [], cards: effects.cards });
    }
    res.status(200).json({ results });
  };

  const limiter = perUserRateLimiter(deps.batchLimit ?? SYNC_BATCH_LIMIT);
  return [
    { method: "post", path: "/api/sync/batch", access: { kind: "protected", roles: FIELD_ROLES }, handlers: [limiter, batch] },
  ];
}
