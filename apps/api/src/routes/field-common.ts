import { randomUUID } from "node:crypto";
import type { BellCardCreated, SyncErrorCode } from "@dravya/shared";
import type { DbClient } from "../db/types.ts";
import { isPgError } from "../db/types.ts";
import { logger } from "../logger.ts";

/**
 * Helpers shared by the Step 3D field-execution routes (sync batch, ad-hoc stops, End Route, joint visits).
 * Everything here runs inside a caller-owned `withSession` transaction; nothing opens its own.
 */

/* -------------------------------------------------------------------------- */
/* Geo                                                                        */
/* -------------------------------------------------------------------------- */

const EARTH_RADIUS_METERS = 6_371_008.8;
const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/** Same Haversine the 0011 joint-visit trigger uses (mean Earth radius 6371008.8 m). */
export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

/* -------------------------------------------------------------------------- */
/* Machine-readable failures                                                  */
/* -------------------------------------------------------------------------- */

export type Failure = { code: SyncErrorCode; retryable: boolean };

/** Thrown inside a sync item (or a joint answer) to reject it with a stable code. */
export class FieldReject extends Error {
  readonly code: SyncErrorCode;
  readonly retryable: boolean;

  constructor(code: SyncErrorCode, retryable = false) {
    super(code);
    this.name = "FieldReject";
    this.code = code;
    this.retryable = retryable;
  }
}

/**
 * The 0010 / 0011 guards raise SQLSTATE 42501 with a machine-readable message. A failed joint-visit GPS check
 * is retryable: the card stays PENDING until its 30-minute window closes.
 */
const TRIGGER_FAILURES: Readonly<Record<string, Failure>> = {
  ROUTE_NOT_STARTED: { code: "ROUTE_NOT_STARTED", retryable: false },
  OCCURRED_AT_IN_FUTURE: { code: "OCCURRED_AT_IN_FUTURE", retryable: false },
  TARGET_NOT_IN_MR_AREA: { code: "TARGET_NOT_IN_MR_AREA", retryable: false },
  TARGET_ALREADY_ON_ROUTE: { code: "TARGET_ALREADY_ON_ROUTE", retryable: false },
  VISIT_NOT_REVISITABLE: { code: "TARGET_ALREADY_CLOSED", retryable: false },
  JOINT_WINDOW_CLOSED: { code: "JOINT_WINDOW_EXPIRED", retryable: false },
  JOINT_WINDOW_STILL_OPEN: { code: "JOINT_WINDOW_EXPIRED", retryable: false },
  JOINT_ACCURACY_TOO_LOW: { code: "JOINT_ACCURACY_TOO_LOW", retryable: true },
  JOINT_TOO_FAR: { code: "JOINT_OUT_OF_RANGE", retryable: true },
  JOINT_NOTE_REQUIRED: { code: "JOINT_NOTE_REQUIRED", retryable: false },
  JOINT_STAMP_INCOMPLETE: { code: "JOINT_STAMP_INCOMPLETE", retryable: false },
  JOINT_CAPTURE_OUT_OF_WINDOW: { code: "JOINT_CAPTURE_OUT_OF_WINDOW", retryable: false },
  JOINT_ANSWER_TIME_REQUIRED: { code: "VALIDATION_FAILED", retryable: false },
};

export function triggerFailureOf(err: unknown): Failure | null {
  if (!isPgError(err, "42501")) return null;
  return TRIGGER_FAILURES[err.message] ?? null;
}

/** Any thrown value -> a stable rejection (never a stack trace, SQL text or constraint name). */
export function failureOf(err: unknown): Failure {
  if (err instanceof FieldReject) return { code: err.code, retryable: err.retryable };

  const trigger = triggerFailureOf(err);
  if (trigger) return trigger;

  if (isPgError(err)) {
    // Plain RLS / privilege denial: the row is not this caller's to write.
    if (err.code === "42501") return { code: "FORBIDDEN", retryable: false };
    if (err.code === "23505") {
      return { code: err.constraint?.includes("route_stop_target") ? "TARGET_ALREADY_CLOSED" : "VALIDATION_FAILED", retryable: false };
    }
    if (err.code === "23503") return { code: "NOT_FOUND", retryable: false };
    if (err.code === "23514" || err.code === "23502" || err.code?.startsWith("22")) {
      return { code: "VALIDATION_FAILED", retryable: false };
    }
  }

  logger.error({ err }, "unexpected error while processing a field item");
  return { code: "INTERNAL_ERROR", retryable: true };
}

/* -------------------------------------------------------------------------- */
/* Stop status roll-up                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Recomputes the stop status from its targets (the MR may update status / arrived_at / completed_at /
 * divert_reason only). Open targets keep it PLANNED / ARRIVED; once every target is closed it becomes
 * COMPLETED (anything worked), MR_DIVERTED (only MR diversions) or EOD_AUTO_DIVERT.
 */
export async function refreshStops(client: DbClient, stopIds: readonly string[], arrivedAt: string | null): Promise<void> {
  if (stopIds.length === 0) return;
  await client.query(
    `UPDATE public.route_plan_stops AS s
     SET status = (CASE
           WHEN agg.open_count > 0 THEN
             (CASE WHEN s.arrived_at IS NOT NULL OR $2::timestamptz IS NOT NULL THEN 'ARRIVED' ELSE s.status::text END)
           WHEN agg.worked_count > 0 THEN 'COMPLETED'
           WHEN agg.diverted_count > 0 THEN 'MR_DIVERTED'
           ELSE 'EOD_AUTO_DIVERT'
         END)::public.visit_status,
         arrived_at = COALESCE(s.arrived_at, $2::timestamptz),
         completed_at = CASE WHEN agg.open_count = 0 AND agg.worked_count > 0 THEN agg.last_finished ELSE s.completed_at END,
         divert_reason = CASE
           WHEN agg.open_count = 0 AND agg.worked_count = 0 AND agg.diverted_count > 0
             THEN COALESCE(s.divert_reason, agg.reason, 'MR_DIVERTED')
           ELSE s.divert_reason
         END,
         updated_at = now()
     FROM (
       SELECT t.route_plan_stop_id AS stop_id,
              count(*) FILTER (WHERE t.status = 'PLANNED')::int AS open_count,
              count(*) FILTER (WHERE t.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET', 'LEFT_WITHOUT_SUBMIT'))::int AS worked_count,
              count(*) FILTER (WHERE t.status = 'MR_DIVERTED')::int AS diverted_count,
              -- An auto-closed sibling's finished_at is the 23:30 IST sweep, not when the MR finished the stop.
              coalesce(max(t.finished_at) FILTER (WHERE t.status <> 'EOD_AUTO_DIVERT'), max(t.finished_at)) AS last_finished,
              max(v.divert_reason) AS reason
       FROM public.route_stop_targets AS t
       LEFT JOIN public.visits AS v ON v.route_stop_target_id = t.id
       WHERE t.route_plan_stop_id = ANY($1::uuid[])
       GROUP BY t.route_plan_stop_id
     ) AS agg
     WHERE s.id = agg.stop_id`,
    [stopIds, arrivedAt],
  );
}

/* -------------------------------------------------------------------------- */
/* Joint-visit card creation                                                  */
/* -------------------------------------------------------------------------- */

const QUALIFYING_STATUSES = new Set(["ON_SITE", "SUBMITTED_VIA_WATERMARK", "DID_NOT_MEET"]);

type PinRow = {
  doctor_id: string | null;
  chemist_id: string | null;
  is_linked_chemist: boolean;
  shared_pin_doctor_id: string | null;
  visit_status: string | null;
};

type PinGroup = { kind: "DOCTOR" | "CHEMIST"; anchorId: string; members: PinRow[] };

/**
 * On a Joint Visit Day, creates the ASM's bell card for every pin of this stop that is now complete:
 *  - one card per shared pin (MAIN_GATE): it sits on the pin-owning doctor and exists only once EVERY doctor of
 *    the stop on that pin has a closing visit; a single-doctor pin is the same rule with one member;
 *  - an independent chemist is its own pin (a chemist linked to the doctor rides on the doctor's card);
 *  - at least one closing visit on the pin must be a submit / DID_NOT_MEET.
 * The 0011 trigger derives the pin, the 30-minute window (from the LATEST device finish time) and stores the card
 * EXPIRED when that window is already over. ON CONFLICT keeps a replay idempotent. A card problem never fails the
 * visit that triggered it: each insert runs in its own savepoint and is logged on failure.
 */
export async function createJointCardsForStop(
  client: DbClient,
  input: { routePlanId: string; stopId: string; mrUserId: string },
  /** Called once per card this call really inserted (never for a replay). The caller pushes it after COMMIT. */
  onCreated?: (card: BellCardCreated) => void,
): Promise<void> {
  const { rows: plans } = await client.query<{ asm_user_id: string | null }>(
    `SELECT p.joint_visit_asm_user_id AS asm_user_id
     FROM public.route_plans AS p
     WHERE p.id = $1 AND p.mr_user_id = $2 AND p.is_joint_visit_day`,
    [input.routePlanId, input.mrUserId],
  );
  const asmUserId = plans[0]?.asm_user_id;
  if (!asmUserId) return;

  const { rows } = await client.query<PinRow>(
    `SELECT t.doctor_id, t.chemist_id, t.is_linked_chemist, d.shared_pin_doctor_id, v.status::text AS visit_status
     FROM public.route_stop_targets AS t
     LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
     LEFT JOIN public.visits AS v ON v.route_stop_target_id = t.id
     WHERE t.route_plan_stop_id = $1`,
    [input.stopId],
  );

  const groups = new Map<string, PinGroup>();
  for (const row of rows) {
    if (row.doctor_id) {
      const anchorId = row.shared_pin_doctor_id ?? row.doctor_id;
      const group = groups.get(`D:${anchorId}`) ?? { kind: "DOCTOR" as const, anchorId, members: [] };
      group.members.push(row);
      groups.set(`D:${anchorId}`, group);
    } else if (row.chemist_id && !row.is_linked_chemist) {
      groups.set(`C:${row.chemist_id}`, { kind: "CHEMIST", anchorId: row.chemist_id, members: [row] });
    }
  }

  for (const group of groups.values()) {
    const complete = group.members.every((m) => m.visit_status !== null);
    const qualifying = group.members.some((m) => m.visit_status !== null && QUALIFYING_STATUSES.has(m.visit_status));
    const anchorPresent = group.kind === "CHEMIST" || group.members.some((m) => m.doctor_id === group.anchorId);
    if (!complete || !qualifying || !anchorPresent) continue;

    await client.query("SAVEPOINT joint_card_sp");
    try {
      // pin_* / window_* are placeholders: the 0011 BEFORE INSERT trigger overwrites all of them.
      // The MR has no SELECT on this table (so no RETURNING): the id is generated here instead.
      const id = randomUUID();
      const doctorId = group.kind === "DOCTOR" ? group.anchorId : null;
      const chemistId = group.kind === "CHEMIST" ? group.anchorId : null;
      // No ON CONFLICT clause: PostgreSQL applies the SELECT policy to such an INSERT, and the MR (write-only on
      // this table) has none, so even DO NOTHING would be refused by RLS. A duplicate pin is a unique violation
      // (23505) that the savepoint absorbs instead.
      await client.query(
        `INSERT INTO public.joint_visit_cards
           (id, route_plan_id, route_plan_stop_id, mr_user_id, asm_user_id, target_type, doctor_id, chemist_id,
            pin_latitude, pin_longitude, window_started_at, window_expires_at)
         VALUES ($8, $1, $2, $3, $4, $5::public.target_type, $6, $7, 0, 0, now(), now() + interval '1 minute')`,
        [input.routePlanId, input.stopId, input.mrUserId, asmUserId, group.kind, doctorId, chemistId, id],
      );
      await client.query("RELEASE SAVEPOINT joint_card_sp");
      onCreated?.({
        id,
        route_plan_id: input.routePlanId,
        route_plan_stop_id: input.stopId,
        mr_user_id: input.mrUserId,
        asm_user_id: asmUserId,
        target_type: group.kind,
        doctor_id: doctorId,
        chemist_id: chemistId,
      });
    } catch (err) {
      await client.query("ROLLBACK TO SAVEPOINT joint_card_sp");
      await client.query("RELEASE SAVEPOINT joint_card_sp");
      // The card of this pin already exists (an earlier sibling closing): nothing to do.
      if ((err as { code?: string }).code !== "23505") {
        logger.warn({ err, stopId: input.stopId }, "joint visit card could not be created");
      }
    }
  }
}
