import { randomUUID } from "node:crypto";
import { routeAutoCloseMs, VISIT_SUBMISSION_STATUSES } from "@dravya/shared";
import type { DbClient } from "../db/types.ts";
import { newEffects, type FieldEffects } from "../realtime/types.ts";
import { createJointCardsForStop, refreshStops } from "./field-common.ts";

/**
 * Closing a route stop target: the single visit row, the target / stop roll-up and the joint card. Shared by the
 * sync batch (visit / divert / left-without-submit / EOD items, ROUTE_ENDED) and REST End Route. Everything runs
 * inside a caller-owned `withSession` transaction.
 */

/** `effects` collects what the live map must hear about once (and only if) the transaction commits. */
export type ClosingCtx = { client: DbClient; userId: string; effects: FieldEffects };

export type TargetRow = {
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
  /** The route's IST date, `YYYY-MM-DD`. */
  plan_date: string;
  /** A closing visit row already exists. The 23:30 IST auto-close never writes one; End Route does. */
  has_visit: boolean;
};

/** The caller's own target, locked for the rest of the item. Anything else is "not found" (no oracle). */
export async function loadTarget(client: DbClient, targetId: string, mrUserId: string): Promise<TargetRow | null> {
  const { rows } = await client.query<TargetRow>(
    `SELECT t.id, t.route_plan_stop_id, s.route_plan_id, t.target_type::text AS target_type, t.doctor_id, t.chemist_id,
            t.status::text AS status, s.origin::text AS origin,
            COALESCE(d.latitude, c.latitude) AS pin_latitude, COALESCE(d.longitude, c.longitude) AS pin_longitude,
            (SELECT count(*)::int FROM public.doctor_chemist_links AS lnk
              JOIN public.chemists AS lc ON lc.id = lnk.chemist_id
              WHERE lnk.doctor_id = t.doctor_id AND lnk.status <> 'REJECTED' AND lc.status::text <> 'REJECTED') AS linked_chemists,
            to_char(p.plan_date, 'YYYY-MM-DD') AS plan_date,
            EXISTS (SELECT 1 FROM public.visits AS v WHERE v.route_stop_target_id = t.id) AS has_visit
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

export async function visitExists(client: DbClient, clientUuid: string): Promise<boolean> {
  const { rows } = await client.query("SELECT 1 FROM public.visits WHERE client_uuid = $1", [clientUuid]);
  return rows.length > 0;
}

/** Outcomes that may replace an MR_DIVERTED closing record when the MR goes back to the stop (migration 0017). */
const REVISIT_STATUSES: ReadonlySet<string> = new Set(["ON_SITE", "SUBMITTED_VIA_WATERMARK", "DID_NOT_MEET", "LEFT_WITHOUT_SUBMIT"]);

const LATE_VISIT_STATUSES: ReadonlySet<string> = new Set(VISIT_SUBMISSION_STATUSES);

/**
 * A VISIT_SUBMISSION that happened on the route day, from IST midnight up to 23:30 IST, for a target the 23:30 IST
 * auto-close later marked EOD_AUTO_DIVERT. That job writes no visit row, so the target is still unworked. An
 * EOD_AUTO_DIVERT target that already has a visit row (End Route, or a worked target the job overwrote) stays closed.
 */
export function isLateAutoClosedVisit(
  target: Pick<TargetRow, "status" | "plan_date" | "has_visit">,
  status: string,
  occurredAt: string,
): boolean {
  if (target.status !== "EOD_AUTO_DIVERT" || target.has_visit || !LATE_VISIT_STATUSES.has(status)) return false;
  const at = Date.parse(occurredAt);
  return at >= Date.parse(`${target.plan_date}T00:00:00+05:30`) && at <= routeAutoCloseMs(target.plan_date);
}

/**
 * True when `status` may close this target: a fresh PLANNED target, a revisit of an MR_DIVERTED one, or the late sync
 * of an offline visit to a target the 23:30 IST auto-close closed (see isLateAutoClosedVisit).
 */
export const canClose = (target: Pick<TargetRow, "status" | "plan_date" | "has_visit">, status: string, occurredAt: string) =>
  target.status === "PLANNED" ||
  (target.status === "MR_DIVERTED" && REVISIT_STATUSES.has(status)) ||
  isLateAutoClosedVisit(target, status, occurredAt);

export type VisitFields = {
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

export const EMPTY_FIELDS: Omit<VisitFields, "status"> = {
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

const outcomeParams = (fields: VisitFields) => [
  fields.status, fields.met, fields.didNotMeetReason, fields.arrivedAt, fields.dwellCompletedAt, fields.timeOnSiteSeconds,
  fields.sniper?.latitude ?? null, fields.sniper?.longitude ?? null, fields.sniper?.accuracy_meters ?? null,
  fields.sniper?.distance_meters ?? null,
  fields.watermark?.latitude ?? null, fields.watermark?.longitude ?? null,
  fields.watermark?.accuracy_meters ?? null, fields.watermark?.captured_at ?? null,
  fields.pobLines === null ? null : JSON.stringify(fields.pobLines),
];

async function insertVisit(ctx: ClosingCtx, target: TargetRow, clientUuid: string, occurredAt: string, fields: VisitFields) {
  const { rows } = await ctx.client.query<{ id: string }>(
    `INSERT INTO public.visits
       (client_uuid, mr_user_id, route_plan_id, route_plan_stop_id, route_stop_target_id, target_type, doctor_id,
        chemist_id, divert_reason, occurred_at, status, met, did_not_meet_reason, arrived_at, dwell_completed_at,
        time_on_site_seconds, sniper_latitude, sniper_longitude, sniper_accuracy_meters, sniper_distance_meters,
        watermark_latitude, watermark_longitude, watermark_accuracy_meters, watermark_captured_at, pob_lines)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::public.target_type, $7::uuid, $8::uuid,
             $9::text, $10::timestamptz, $11::public.visit_status, $12::boolean, $13::text, $14::timestamptz,
             $15::timestamptz, $16::integer, $17::double precision, $18::double precision, $19::real, $20::real,
             $21::double precision, $22::double precision, $23::real, $24::timestamptz, $25::jsonb)
     ON CONFLICT (client_uuid) DO NOTHING
     RETURNING id`,
    [
      clientUuid, ctx.userId, target.route_plan_id, target.route_plan_stop_id, target.id, target.target_type,
      target.doctor_id, target.chemist_id, fields.divertReason, occurredAt, ...outcomeParams(fields),
    ],
  );
  return rows[0]?.id ?? null;
}

/**
 * Revisit: the MR_DIVERTED row becomes the real outcome in place (visits.route_stop_target_id is UNIQUE). The new
 * client_uuid replaces the divert's, so a replay of this revisit is caught by visitExists like any other item;
 * divert_reason stays as history. The 0017 guard re-stamps recorded_at / sync_lag_seconds.
 */
async function reviseDivertedVisit(ctx: ClosingCtx, target: TargetRow, clientUuid: string, occurredAt: string, fields: VisitFields) {
  const { rows } = await ctx.client.query<{ id: string }>(
    `UPDATE public.visits
     SET client_uuid = $2::uuid, occurred_at = $3::timestamptz, status = $4::public.visit_status, met = $5::boolean,
         did_not_meet_reason = $6::text, arrived_at = $7::timestamptz, dwell_completed_at = $8::timestamptz,
         time_on_site_seconds = $9::integer, sniper_latitude = $10::double precision,
         sniper_longitude = $11::double precision, sniper_accuracy_meters = $12::real, sniper_distance_meters = $13::real,
         watermark_latitude = $14::double precision, watermark_longitude = $15::double precision,
         watermark_accuracy_meters = $16::real, watermark_captured_at = $17::timestamptz, pob_lines = $18::jsonb
     WHERE route_stop_target_id = $1 AND status = 'MR_DIVERTED'
     RETURNING id`,
    [target.id, clientUuid, occurredAt, ...outcomeParams(fields)],
  );
  return rows[0]?.id ?? null;
}

/**
 * Records the target's single closing visit (idempotent on client_uuid), finishes the target, rolls the stop
 * status up and, on a Joint Visit Day, lets the stop's completed pins raise their bell card. A PLANNED target (or an
 * auto-closed one with no visit row) gets a new visit; an MR_DIVERTED one is revisited in place. Returns the visit id,
 * or null when nothing was written (a replay): then nothing else is touched.
 */
export async function closeTarget(
  ctx: ClosingCtx,
  target: TargetRow,
  clientUuid: string,
  occurredAt: string,
  fields: VisitFields,
): Promise<string | null> {
  const { client } = ctx;
  const revisit = target.status === "MR_DIVERTED";
  const visitId = revisit
    ? await reviseDivertedVisit(ctx, target, clientUuid, occurredAt, fields)
    : await insertVisit(ctx, target, clientUuid, occurredAt, fields);
  if (!visitId) return null;

  await client.query(
    `UPDATE public.route_stop_targets
     SET status = $2::public.visit_status, finished_at = $3::timestamptz, updated_at = now()
     WHERE id = $1 AND status = $4::public.visit_status`,
    [target.id, fields.status, occurredAt, target.status],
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

/**
 * End Route (REST or ROUTE_ENDED): closes every still-PLANNED target of the MR's route as EOD_AUTO_DIVERT (no Red
 * Alert, `total_visit_count` untouched). MR_DIVERTED and worked targets keep their outcome. Server-generated
 * client_uuids: End Route is one-way, so there is no replay. Returns how many targets this call closed.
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
  const ctx: ClosingCtx = { client, userId: mrUserId, effects };
  let closed = 0;
  for (const row of rows) {
    const target = await loadTarget(client, row.id, mrUserId);
    if (!target || target.status !== "PLANNED") continue;
    const visitId = await closeTarget(ctx, target, randomUUID(), occurredAt, { ...EMPTY_FIELDS, status: "EOD_AUTO_DIVERT" });
    if (visitId !== null) closed += 1;
  }
  return closed;
}
