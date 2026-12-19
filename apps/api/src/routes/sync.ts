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
import { DEFAULT_JOINT_VISIT_CONFIG, type JointVisitConfig } from "../config/joint-visit.ts";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { perUserRateLimiter, type Limit } from "../middleware/rate-limit.ts";
import { readPublication } from "../realtime/queries.ts";
import { markEffects, newEffects, restoreEffects, type FieldEffects, type LivePublisher } from "../realtime/types.ts";
import { rescoreAfterSync } from "../services/scoring-hooks.ts";
import { notifyAdHocStop } from "./ad-hoc-notify.ts";
import { executionFits, recordVisitExecution, visitExecutionOf, type VisitExecution } from "./execution-payload.ts";
import { canClose, closeTarget, EMPTY_FIELDS, loadTarget, visitExists, type TargetRow, type VisitFields } from "./field-closing.ts";
import { FieldReject, failureOf, haversineMeters } from "./field-common.ts";
import { answerJointCard } from "./joint-visits.ts";
import { addAdHocStopForMr, endRouteForMr, RouteDayError, startRouteForMr, type RouteDayErrorCode } from "./route-day.ts";

/** POST /api/sync/batch budget per user (security standard: 30 req / min). */
export const SYNC_BATCH_LIMIT: Limit = { limit: 30, windowMs: 60_000 };

export type SyncDeps = { sessions: Sessions; batchLimit?: Limit; publisher?: LivePublisher; jointVisit?: JointVisitConfig };

const FIELD_ROLES: readonly Role[] = ["MR", "ASM"];

/** A sharp Sniper Ping may differ from the device-measured distance by float / pin rounding only. */
const DOORSTEP_TOLERANCE_METERS = 1;

type Outcome = { ok: true } | { ok: false; code: SyncErrorCode; retryable: boolean };
const ACCEPTED: Outcome = { ok: true };

/**
 * `effects` collects what the live map must hear about once (and only if) the transaction commits; `scoredEvents`
 * the accepted doctor / chemist forms to rescore after COMMIT.
 */
type Ctx = {
  client: DbClient;
  userId: string;
  role: Role;
  effects: FieldEffects;
  scoredEvents: string[];
  jointVisitWindowMinutes: number;
};

/** Which roles may submit which event. Everything not listed is MR-only. */
const ALLOWED_ROLES: Partial<Record<SyncItem["event_type"], readonly Role[]>> = {
  JOINT_VISIT_ANSWER: ["ASM"],
  DLP_INCIDENT: ["MR", "ASM"],
  CONSENT_RECORD: ["MR", "ASM"],
};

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

async function handleVisitSubmission(ctx: Ctx, item: SyncItemOf<"VISIT_SUBMISSION">, execution: VisitExecution): Promise<Outcome> {
  const { client } = ctx;
  const p = item.payload;

  // The Step 4.5 rows are written in the same savepoint as the visit, so this also covers their client_event_id.
  if (await visitExists(client, item.client_uuid)) return ACCEPTED;

  const target = await loadTarget(client, p.route_stop_target_id, ctx.userId);
  if (!target) throw new FieldReject("NOT_FOUND");
  // A PLANNED target, the revisit of one the MR diverted earlier, or an offline visit from before the 23:30 IST
  // auto-close of its route day; every other outcome is final.
  if (!canClose(target, p.status, item.occurred_at)) throw new FieldReject("TARGET_ALREADY_CLOSED");
  if (!executionFits(target.target_type, p.met, execution)) throw new FieldReject("VALIDATION_FAILED");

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

  await recordVisitExecution(ctx, { clientUuid: item.client_uuid, occurredAt: item.occurred_at, target, gpsMocked: p.gpsMocked === true }, execution);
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
  // A revisited MR_DIVERTED target may still end LEFT_WITHOUT_SUBMIT; a second divert of it is refused.
  if (!canClose(target, item.event_type, item.occurred_at)) {
    // An end-of-day sweep over a target the MR already worked (or diverted) is simply a no-op.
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

/* -------------------------------------------------------------------------- */
/* Route day: ad-hoc stop / End Route                                         */
/* -------------------------------------------------------------------------- */

const ROUTE_DAY_REJECTIONS: Readonly<Record<RouteDayErrorCode, SyncErrorCode>> = {
  ROUTE_NOT_FOUND: "NOT_FOUND",
  ROUTE_NOT_STARTED: "ROUTE_NOT_STARTED",
  ROUTE_ALREADY_ENDED: "ROUTE_ALREADY_ENDED",
  ROUTE_NOT_WORKDAY: "VALIDATION_FAILED",
  ROUTE_TERRITORY_CHANGED: "TARGET_NOT_IN_MR_AREA",
  NAVIGATION_NOT_TODAY: "ROUTE_NOT_TODAY",
  OCCURRED_AT_IN_FUTURE: "OCCURRED_AT_IN_FUTURE",
  CLIENT_UUID_CONFLICT: "VALIDATION_FAILED",
  TARGET_NOT_ACTIVE: "TARGET_NOT_ACTIVE",
  QUESTION_BANK_INCOMPLETE: "QUESTION_BANK_INCOMPLETE",
};

/** Route-day failures become stable sync codes; database guard errors fall through to failureOf. */
async function routeDay(fn: () => Promise<Outcome>): Promise<Outcome> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof RouteDayError) throw new FieldReject(ROUTE_DAY_REJECTIONS[err.code]);
    throw err;
  }
}

/**
 * AD_HOC_STOP_ADDED: the offline twin of POST /api/routes/:id/ad-hoc-stops. The item's client_uuid is the stop's
 * idempotency key, so a replay answers ACCEPTED without a second stop; the device-generated stop / target ids let
 * later visit items reference the stop. The direct ASM is notified after COMMIT.
 */
function handleAdHocStop(ctx: Ctx, item: SyncItemOf<"AD_HOC_STOP_ADDED">): Promise<Outcome> {
  const p = item.payload;
  return routeDay(async () => {
    const result = await addAdHocStopForMr(ctx.client, {
      mrUserId: ctx.userId,
      routePlanId: p.route_plan_id,
      clientUuid: item.client_uuid,
      stopId: p.route_plan_stop_id,
      targets: p.targets,
    });
    if (result.created) {
      ctx.effects.adHocStops.push({ routeId: p.route_plan_id, stopId: result.stopId });
      ctx.effects.liveTouched = true;
    }
    return ACCEPTED;
  });
}

/**
 * ROUTE_START: the offline twin of POST /api/routes/:id/start. Idempotent — a route that is already started
 * accepts the replay. The device start fix, when present, is stored as one location ping keyed by this item's
 * client_uuid so a replay does not move the pin twice.
 */
function handleRouteStart(ctx: Ctx, item: SyncItemOf<"ROUTE_START">): Promise<Outcome> {
  const p = item.payload;
  return routeDay(async () => {
    const result = await startRouteForMr(ctx.client, {
      mrUserId: ctx.userId,
      routePlanId: p.route_plan_id,
      startedAt: p.started_at,
    });
    if (result.started) ctx.effects.liveTouched = true;
    if (p.start_fix) {
      const { rowCount } = await ctx.client.query(
        `INSERT INTO public.location_pings
           (client_uuid, mr_user_id, route_plan_id, ping_kind, latitude, longitude, accuracy_meters, platform, occurred_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'LOCATION_PING'::public.ping_kind, $4::double precision, $5::double precision,
                 $6::real, $7::public.device_platform, $8::timestamptz)
         ON CONFLICT (client_uuid) DO NOTHING`,
        [item.client_uuid, ctx.userId, p.route_plan_id, p.start_fix.latitude, p.start_fix.longitude, p.start_fix.accuracy_meters, p.platform, item.occurred_at],
      );
      if (rowCount === 1) ctx.effects.pingWritten = true;
    }
    return ACCEPTED;
  });
}

/**
 * ROUTE_ENDED: the offline twin of POST /api/routes/:id/end. Stores the MR's note, closes only still-PLANNED targets
 * as EOD_AUTO_DIVERT (MR_DIVERTED and worked targets keep their outcome) and never raises a Red Alert. One-way, so
 * a replay (or a late item after the 11:30 PM IST auto-close) changes nothing but a still-missing note.
 */
function handleRouteEnded(ctx: Ctx, item: SyncItemOf<"ROUTE_ENDED">): Promise<Outcome> {
  const p = item.payload;
  return routeDay(async () => {
    await endRouteForMr(ctx.client, {
      mrUserId: ctx.userId,
      routePlanId: p.route_plan_id,
      requestedAt: item.occurred_at,
      eodNote: p.eod_note,
      effects: ctx.effects,
    });
    return ACCEPTED;
  });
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
            NULL::double precision AS pin_longitude, 0 AS linked_chemists,
            to_char(p.plan_date, 'YYYY-MM-DD') AS plan_date, false AS has_visit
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

function dispatch(ctx: Ctx, item: SyncItem, execution: VisitExecution): Promise<Outcome> {
  switch (item.event_type) {
    case "VISIT_SUBMISSION":
      return handleVisitSubmission(ctx, item, execution);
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
    case "AD_HOC_STOP_ADDED":
      return handleAdHocStop(ctx, item);
    case "ROUTE_START":
      return handleRouteStart(ctx, item);
    case "ROUTE_ENDED":
      return handleRouteEnded(ctx, item);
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
  const execution = item.event_type === "VISIT_SUBMISSION" ? visitExecutionOf(item.payload) : {};

  // Items run strictly one after another and each savepoint is released before the next, so one fixed name suffices.
  const mark = markEffects(ctx.effects);
  await ctx.client.query("SAVEPOINT sync_item");
  try {
    const outcome = await dispatch(ctx, item, execution);
    await ctx.client.query("RELEASE SAVEPOINT sync_item");
    if (outcome.ok && (execution.doctorVisit || execution.chemistAudit)) ctx.scoredEvents.push(clientUuid);
    return outcome.ok ? { client_uuid: clientUuid, status: "ACCEPTED" } : rejected(clientUuid, outcome.code, outcome.retryable);
  } catch (err) {
    await ctx.client.query("ROLLBACK TO SAVEPOINT sync_item");
    await ctx.client.query("RELEASE SAVEPOINT sync_item");
    restoreEffects(ctx.effects, mark); // a rolled-back item must not leave phantom notifications behind
    const failure = failureOf(err);
    return rejected(clientUuid, failure.code, failure.retryable);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type LooseItem = { client_uuid: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readLoose(raw: LooseItem): { eventType: string | null; payload: Record<string, unknown>; occurredMs: number | null } {
  const obj = raw as LooseItem & { event_type?: unknown; payload?: unknown; occurred_at?: unknown };
  const occurredMs = typeof obj.occurred_at === "string" ? Date.parse(obj.occurred_at) : Number.NaN;
  return {
    eventType: typeof obj.event_type === "string" ? obj.event_type : null,
    payload: asRecord(obj.payload) ?? {},
    occurredMs: Number.isFinite(occurredMs) ? occurredMs : null,
  };
}

const VISIT_RANK = 2;

/** Oldest first; an item without a readable occurred_at (rejected later by the schema) sorts after every dated one. */
function byOccurredAt(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

/**
 * Per-route lifecycle. Rank order is strict:
 * 0 ROUTE_START, 1 ad-hoc stop, 2 VISIT_SUBMISSION, 3 breadcrumb (location ping / heartbeat),
 * 4 manual divert, 5 EOD_AUTO_DIVERT, 6 ROUTE_ENDED.
 * A visit therefore lands before an end-of-day sweep of the same target, and ROUTE_ENDED is always last.
 */
function lifecycleRank(eventType: string | null): number {
  switch (eventType) {
    case "ROUTE_START":
      return 0;
    case "AD_HOC_STOP_ADDED":
      return 1;
    case "VISIT_SUBMISSION":
      return VISIT_RANK;
    case "LOCATION_PING":
    case "LOCATION_HEARTBEAT":
      return 3;
    case "MR_DIVERTED":
    case "LEFT_WITHOUT_SUBMIT":
    case "YELLOW_ALERT":
      return 4;
    case "EOD_AUTO_DIVERT":
      return 5;
    case "ROUTE_ENDED":
      return 6;
    default:
      return 3;
  }
}

/**
 * Same-route items run ROUTE_START, then AD_HOC_STOP_ADDED, then VISIT_SUBMISSION, breadcrumbs, manual
 * diverts, and EOD_AUTO_DIVERT, with ROUTE_ENDED last — even when the device queued them backwards.
 * Results are still returned in request order. Targets created by an ad-hoc stop in this batch are
 * attributed to that stop's route so their visits wait for the stop. Visits run in device time order across routes,
 * so a multi-day offline chain for one doctor (Visit 3 on day 1, Visit 4 on day 2) reaches the stage guard in order.
 */
async function orderSyncItems(client: DbClient, items: readonly LooseItem[]): Promise<{ raw: LooseItem; index: number }[]> {
  const declared = new Map<string, string>();
  const targetIds: string[] = [];
  for (const raw of items) {
    const { eventType, payload } = readLoose(raw);
    const routeId = payload.route_plan_id;
    if (eventType === "AD_HOC_STOP_ADDED" && typeof routeId === "string" && Array.isArray(payload.targets)) {
      for (const target of payload.targets) {
        const id = asRecord(target)?.route_stop_target_id;
        if (typeof id === "string") declared.set(id, routeId);
      }
    }
    const targetId = payload.route_stop_target_id;
    if (typeof targetId === "string" && UUID_RE.test(targetId) && !declared.has(targetId)) targetIds.push(targetId);
  }

  const routeOfTarget = new Map<string, string>(declared);
  if (targetIds.length > 0) {
    const { rows } = await client.query<{ id: string; route_plan_id: string }>(
      `SELECT t.id, s.route_plan_id
       FROM public.route_stop_targets AS t
       JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
       WHERE t.id = ANY($1::uuid[])`,
      [targetIds],
    );
    for (const row of rows) routeOfTarget.set(row.id, row.route_plan_id);
  }

  const indexed = items.map((raw, index) => {
    const { eventType, payload, occurredMs } = readLoose(raw);
    const fromPayload = typeof payload.route_plan_id === "string" ? payload.route_plan_id : null;
    const fromTarget = typeof payload.route_stop_target_id === "string" ? (routeOfTarget.get(payload.route_stop_target_id) ?? null) : null;
    return { raw, index, routeId: fromPayload ?? fromTarget ?? "", rank: lifecycleRank(eventType), occurredMs };
  });
  // Rank first, so a visit whose target is not on the server yet still waits for every ROUTE_START and
  // AD_HOC_STOP_ADDED in the batch. Inside the visit rank, device time comes next; route id then request order
  // break the remaining ties.
  indexed.sort(
    (a, b) =>
      a.rank - b.rank ||
      (a.rank === VISIT_RANK ? byOccurredAt(a.occurredMs, b.occurredMs) : 0) ||
      a.routeId.localeCompare(b.routeId) ||
      a.index - b.index,
  );
  return indexed;
}

export function syncRoutes(deps: SyncDeps): RouteSpec[] {
  const { sessions } = deps;
  const jointVisitWindowMinutes = (deps.jointVisit ?? DEFAULT_JOINT_VISIT_CONFIG).windowMinutes;

  const batch: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    // Only the envelope (1..100 items, distinct UUID client_uuids) can fail the whole request with a 400.
    const envelope = parseInput(SyncBatchEnvelopeSchema, req.body);

    const { results, effects, publication, scoredEvents } = await sessions.withSession(userId, role, async (client) => {
      const effects = newEffects();
      const ctx: Ctx = { client, userId, role, effects, scoredEvents: [], jointVisitWindowMinutes };
      const ordered = await orderSyncItems(client, envelope.items);
      const out: SyncItemResult[] = new Array(envelope.items.length);
      for (const entry of ordered) {
        out[entry.index] = await processItem(ctx, entry.raw);
      }
      // Read what the live map needs while the (about to commit) data is still visible to this very session.
      const wantsPosition = role === "MR" && (effects.pingWritten || effects.liveTouched);
      const publication =
        deps.publisher && (wantsPosition || effects.alertIds.length > 0)
          ? await readPublication(client, { mrUserId: wantsPosition ? userId : null, alertIds: effects.alertIds })
          : undefined;
      return { results: out, effects, publication, scoredEvents: ctx.scoredEvents };
    });

    // Post-commit only: a rolled-back batch never reaches the map.
    if (deps.publisher && (publication || effects.cards.length > 0)) {
      deps.publisher.publish({ position: publication?.position, alerts: publication?.alerts ?? [], cards: effects.cards });
    }
    for (const stop of effects.adHocStops) await notifyAdHocStop(sessions, { userId, role }, stop.routeId, stop.stopId);
    // Once for the batch, after COMMIT: repeated MRs and doctors (visits plus RCPA / CV-2) collapse to one rescore each.
    await rescoreAfterSync(sessions, { userId, role }, scoredEvents);
    res.status(200).json({ results });
  };

  const limiter = perUserRateLimiter(deps.batchLimit ?? SYNC_BATCH_LIMIT);
  return [
    { method: "post", path: "/api/sync/batch", access: { kind: "protected", roles: FIELD_ROLES }, handlers: [limiter, batch] },
  ];
}
