import { DEVICE_CLOCK_SKEW_MAX_SECONDS, type AdHocStopTargetInput, type EndRouteSummary } from "@dravya/shared";
import type { DbClient } from "../db/types.ts";
import type { FieldEffects } from "../realtime/types.ts";
import { autoDivertOpenTargets } from "./field-closing.ts";
import { lockKey } from "./territory-common.ts";

/**
 * The MR's day-of-route writes shared by REST (POST /api/routes/:id/start, ad-hoc stops, end) and the offline
 * sync batch (ROUTE_START, AD_HOC_STOP_ADDED, ROUTE_ENDED). Both run inside a caller-owned `withSession`
 * transaction; each caller maps a RouteDayError code to its own HTTP / sync rejection.
 */

export type RouteDayErrorCode =
  | "ROUTE_NOT_FOUND"
  | "ROUTE_NOT_STARTED"
  | "ROUTE_ALREADY_ENDED"
  | "ROUTE_NOT_WORKDAY"
  | "ROUTE_TERRITORY_CHANGED"
  | "NAVIGATION_NOT_TODAY"
  | "OCCURRED_AT_IN_FUTURE"
  | "CLIENT_UUID_CONFLICT"
  | "TARGET_NOT_ACTIVE"
  | "QUESTION_BANK_INCOMPLETE";

export class RouteDayError extends Error {
  readonly code: RouteDayErrorCode;
  /** Optional sentence returned to the MR on the REST path. The sync batch keeps the machine code only. */
  readonly clientMessage?: string;

  constructor(code: RouteDayErrorCode, clientMessage?: string) {
    super(code);
    this.name = "RouteDayError";
    this.code = code;
    this.clientMessage = clientMessage;
  }
}

const TERRITORY_CHANGED_MESSAGE =
  "One or more planned doctors/chemists are no longer active in your assigned territory. Please ask your ASM to update the route.";

/* -------------------------------------------------------------------------- */
/* End Route                                                                  */
/* -------------------------------------------------------------------------- */

export type EndRouteResult = {
  endedAt: Date;
  eodNote: string | null;
  summary: EndRouteSummary;
  /** True only for the call that really ended the route (a repeat call changes nothing). */
  ended: boolean;
};

/**
 * End Route (one-way): every still-PLANNED target becomes EOD_AUTO_DIVERT (no Red Alert, total_visit_count
 * untouched; MR_DIVERTED and worked targets keep their outcome), `route_ended_at` is stamped with the MR's note and
 * the EOD counts are returned. A repeat call returns the same summary; it only fills in the note when the 11:30 PM IST
 * auto-close ended the route first (eod_note still NULL).
 */
export async function endRouteForMr(
  client: DbClient,
  input: { mrUserId: string; routePlanId: string; requestedAt: string | undefined; eodNote: string; effects: FieldEffects },
): Promise<EndRouteResult> {
  const { rows } = await client.query<{
    route_started_at: Date | null;
    route_ended_at: Date | null;
    eod_note: string | null;
    now_ms: string;
  }>(
    `SELECT p.route_started_at, p.route_ended_at, p.eod_note, (extract(epoch FROM now()) * 1000)::bigint::text AS now_ms
     FROM public.route_plans AS p
     WHERE p.id = $1 AND p.mr_user_id = $2 AND p.status = 'PUBLISHED'
     FOR UPDATE OF p`,
    [input.routePlanId, input.mrUserId],
  );
  const plan = rows[0];
  if (!plan) throw new RouteDayError("ROUTE_NOT_FOUND");
  if (plan.route_started_at === null) throw new RouteDayError("ROUTE_NOT_STARTED");

  let endedAt = plan.route_ended_at;
  let eodNote = plan.eod_note;
  let ended = false;
  if (endedAt === null) {
    const nowMs = Number(plan.now_ms);
    const requested = input.requestedAt ? Date.parse(input.requestedAt) : nowMs;
    if (requested > nowMs + DEVICE_CLOCK_SKEW_MAX_SECONDS * 1000) throw new RouteDayError("OCCURRED_AT_IN_FUTURE");
    // Never before Start Route (route_plans_lifecycle_order) and never after the server clock.
    const stamped = new Date(Math.min(nowMs, Math.max(requested, plan.route_started_at.getTime())));

    await autoDivertOpenTargets(client, input.mrUserId, input.routePlanId, stamped.toISOString(), input.effects);
    const { rows: closed } = await client.query<{ route_ended_at: Date; eod_note: string | null }>(
      `UPDATE public.route_plans SET route_ended_at = $2::timestamptz, eod_note = $3::text, updated_at = now()
       WHERE id = $1 AND route_ended_at IS NULL
       RETURNING route_ended_at, eod_note`,
      [input.routePlanId, stamped.toISOString(), input.eodNote],
    );
    if (!closed[0]) throw new Error("End Route update matched no row");
    endedAt = closed[0].route_ended_at;
    eodNote = closed[0].eod_note;
    ended = true;
    input.effects.liveTouched = true; // the MR's dot flips to ROUTE_ENDED
  } else if (eodNote === null) {
    const { rows: noted } = await client.query<{ eod_note: string | null }>(
      `UPDATE public.route_plans SET eod_note = $2::text, updated_at = now()
       WHERE id = $1 AND eod_note IS NULL
       RETURNING eod_note`,
      [input.routePlanId, input.eodNote],
    );
    eodNote = noted[0]?.eod_note ?? null;
  }

  return { endedAt, eodNote, summary: await endRouteSummary(client, input.routePlanId), ended };
}

/** End-of-day counts over every target of the route (each target has exactly one closing outcome). */
export async function endRouteSummary(client: DbClient, routePlanId: string): Promise<EndRouteSummary> {
  const { rows } = await client.query<EndRouteSummary>(
    `SELECT count(*)::int AS total_targets,
            count(*) FILTER (WHERE t.status::text IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK'))::int AS visited,
            count(*) FILTER (WHERE t.status::text = 'DID_NOT_MEET')::int AS did_not_meet,
            count(*) FILTER (WHERE t.status::text = 'MR_DIVERTED')::int AS mr_diverted,
            count(*) FILTER (WHERE t.status::text = 'LEFT_WITHOUT_SUBMIT')::int AS left_without_submit,
            count(*) FILTER (WHERE t.status::text = 'EOD_AUTO_DIVERT')::int AS eod_auto_diverted,
            (SELECT count(*)::int FROM public.visits AS v
              WHERE v.route_plan_id = $1 AND v.deviation_status = 'UNAPPROVED_DEVIATION' AND v.met IS TRUE)
              AS ad_hoc_pending_approval
     FROM public.route_stop_targets AS t
     JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
     WHERE s.route_plan_id = $1`,
    [routePlanId],
  );
  return rows[0]!;
}

/* -------------------------------------------------------------------------- */
/* Start Route                                                                */
/* -------------------------------------------------------------------------- */

export type StartRouteResult = {
  /** True only for the call that stamped `route_started_at`. A replay of an already-started route is false. */
  started: boolean;
};

/**
 * Start Route. Stamps `route_started_at` / `navigation_started_at` once and freezes the Layer-1 question
 * snapshot for every planned target. A route that is already started returns `{ started: false }` and does
 * not rewrite the stamps, so a replayed ROUTE_START (or a second tap) is success. `startedAt` is the device
 * clock, clamped so it is never in the future; omitted means the server clock (REST Start Navigation).
 */
export async function startRouteForMr(
  client: DbClient,
  input: { mrUserId: string; routePlanId: string; startedAt?: string | undefined },
): Promise<StartRouteResult> {
  const { rows } = await client.query<{
    plan_date: string;
    day_type: string;
    route_started_at: Date | null;
    ist_today: string;
    now_ms: string;
  }>(
    // No FOR UPDATE: a leave day or a future plan is visible to the MR but not updatable, and SELECT FOR
    // UPDATE would hide it. The stamp UPDATE below takes the row lock once the plan is actually startable.
    `SELECT p.plan_date::text AS plan_date, p.day_type::text AS day_type, p.route_started_at,
            to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS ist_today,
            (extract(epoch FROM now()) * 1000)::bigint::text AS now_ms
     FROM public.route_plans AS p
     WHERE p.id = $1 AND p.mr_user_id = $2 AND p.status = 'PUBLISHED'`,
    [input.routePlanId, input.mrUserId],
  );
  const plan = rows[0];
  if (!plan) throw new RouteDayError("ROUTE_NOT_FOUND");
  // Already started (including after End Route): the replay is success and must not re-run the ghost / bank guards.
  if (plan.route_started_at !== null) return { started: false };

  if (plan.day_type !== "WORKDAY") throw new RouteDayError("ROUTE_NOT_WORKDAY");
  if (plan.plan_date !== plan.ist_today) throw new RouteDayError("NAVIGATION_NOT_TODAY");

  const nowMs = Number(plan.now_ms);
  let stamp: string | null = null;
  if (input.startedAt) {
    const requested = Date.parse(input.startedAt);
    if (!Number.isFinite(requested) || requested > nowMs + DEVICE_CLOCK_SKEW_MAX_SECONDS * 1000) {
      throw new RouteDayError("OCCURRED_AT_IN_FUTURE");
    }
    stamp = new Date(Math.min(nowMs, requested)).toISOString();
  }

  // Ghost-route guard: every planned (non-ad-hoc) target must still resolve to an ACTIVE doctor / chemist that
  // this MR's RLS session can see. A target hidden by RLS or deactivated since planning fails the start before
  // anything is stamped or frozen (the throw rolls it back).
  const { rows: ghosts } = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n
     FROM public.route_plan_stops AS s
     JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
     LEFT JOIN public.doctors AS d ON d.id = t.doctor_id AND d.status::text = 'ACTIVE'
     LEFT JOIN public.chemists AS c ON c.id = t.chemist_id AND c.status::text = 'ACTIVE'
     WHERE s.route_plan_id = $1
       AND s.origin <> 'MR_AD_HOC'
       AND d.id IS NULL AND c.id IS NULL`,
    [input.routePlanId],
  );
  if ((ghosts[0]?.n ?? 0) > 0) throw new RouteDayError("ROUTE_TERRITORY_CHANGED", TERRITORY_CHANGED_MESSAGE);

  const { rowCount } = await client.query(
    `UPDATE public.route_plans
     SET route_started_at = COALESCE(route_started_at, COALESCE($2::timestamptz, now())),
         navigation_started_at = COALESCE(navigation_started_at, COALESCE($2::timestamptz, now())),
         updated_at = now()
     WHERE id = $1`,
    [input.routePlanId, stamp],
  );
  if (rowCount === 0) throw new RouteDayError("ROUTE_NOT_FOUND");

  // Freeze LEAST(total_visit_count + 1, 9) Layer-1 questions for every planned target that has no form yet.
  // Ad-hoc stops are excluded: the device creates those on the fly. Re-running adds nothing.
  await client.query(
    `INSERT INTO public.questionnaire_instances
       (target_type, doctor_id, chemist_id, mr_user_id, route_plan_stop_id, visit_number, source_type,
        questions_snapshot, status)
     SELECT t.target_type, t.doctor_id, t.chemist_id, $2::uuid, s.id, v.visit_number,
            'STATIC_BANK'::public.questionnaire_source_type, q.snapshot, 'PENDING'::public.questionnaire_status
     FROM public.route_plan_stops AS s
     JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
     LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
     LEFT JOIN public.chemists AS c ON c.id = t.chemist_id
     CROSS JOIN LATERAL (
       SELECT LEAST(COALESCE(d.total_visit_count, c.total_visit_count) + 1, 9) AS visit_number
     ) AS v
     CROSS JOIN LATERAL (
       SELECT jsonb_agg(
                jsonb_build_object(
                  'question_bank_id', qb.id,
                  'question_key', qb.question_key,
                  'question_text', qb.question_text,
                  'question_type', qb.question_type::text,
                  'options', qb.options,
                  'allow_other', qb.allow_other,
                  'is_required', qb.is_required,
                  'sort_order', qb.sort_order,
                  'layer', qb.layer
                )
                ORDER BY qb.sort_order, qb.id
              ) AS snapshot
       FROM public.question_bank AS qb
       WHERE qb.target_type = t.target_type AND qb.layer = 1 AND qb.visit_number = v.visit_number AND qb.is_active
     ) AS q
     WHERE s.route_plan_id = $1
       AND s.origin <> 'MR_AD_HOC'
       AND COALESCE(d.total_visit_count, c.total_visit_count) IS NOT NULL
       AND q.snapshot IS NOT NULL
     ON CONFLICT ON CONSTRAINT questionnaire_instances_stop_target_key DO NOTHING`,
    [input.routePlanId, input.mrUserId],
  );

  const { rows: missing } = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n
     FROM public.route_plan_stops AS s
     JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
     LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
     LEFT JOIN public.chemists AS c ON c.id = t.chemist_id
     WHERE s.route_plan_id = $1
       AND s.origin <> 'MR_AD_HOC'
       AND COALESCE(d.total_visit_count, c.total_visit_count) IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.questionnaire_instances AS q
         WHERE q.route_plan_stop_id = s.id
           AND q.doctor_id IS NOT DISTINCT FROM t.doctor_id
           AND q.chemist_id IS NOT DISTINCT FROM t.chemist_id
       )`,
    [input.routePlanId],
  );
  if ((missing[0]?.n ?? 0) > 0) throw new RouteDayError("QUESTION_BANK_INCOMPLETE");
  return { started: true };
}

/* -------------------------------------------------------------------------- */
/* Ad-hoc stop                                                                */
/* -------------------------------------------------------------------------- */

export type AdHocTargetOut = {
  route_stop_target_id: string;
  target_type: string;
  doctor_id: string | null;
  chemist_id: string | null;
  is_linked_chemist: boolean;
  questionnaire_instance_id: string | null;
};

export type AdHocStopResult = { created: boolean; stopId: string; sequence: number; targets: AdHocTargetOut[] };

async function loadAdHocTargets(client: DbClient, stopId: string): Promise<AdHocTargetOut[]> {
  const { rows } = await client.query<AdHocTargetOut>(
    `SELECT t.id AS route_stop_target_id, t.target_type::text AS target_type, t.doctor_id, t.chemist_id,
            t.is_linked_chemist, q.id AS questionnaire_instance_id
     FROM public.route_stop_targets AS t
     LEFT JOIN public.questionnaire_instances AS q
       ON q.route_plan_stop_id = t.route_plan_stop_id
      AND q.doctor_id IS NOT DISTINCT FROM t.doctor_id
      AND q.chemist_id IS NOT DISTINCT FROM t.chemist_id
     WHERE t.route_plan_stop_id = $1
     ORDER BY (t.target_type = 'DOCTOR') DESC, t.created_at, t.id`,
    [stopId],
  );
  return rows;
}

/**
 * MR adds an ACTIVE doctor / chemist of an Area currently assigned to them to today's started route. A visible but
 * not-ACTIVE entity (e.g. the MR's own PENDING_APPROVAL doctor) is TARGET_NOT_ACTIVE; the 0011 guards remain the
 * authority for in-Area + not-already-on-route (an entity hidden by RLS fails there as TARGET_NOT_IN_MR_AREA, so
 * nothing leaks). The stop is always an UNAPPROVED_DEVIATION until the direct ASM decides before 9:30 PM IST.
 * `clientUuid` (route_plan_stops.client_uuid) makes it idempotent; `stopId` / target ids may be device-generated.
 */
export async function addAdHocStopForMr(
  client: DbClient,
  input: {
    mrUserId: string;
    routePlanId: string;
    clientUuid: string;
    stopId?: string | undefined;
    targets: readonly AdHocStopTargetInput[];
  },
): Promise<AdHocStopResult> {
  const { routePlanId: id, mrUserId } = input;
  const { rows } = await client.query<{
    route_started_at: Date | null;
    route_ended_at: Date | null;
    plan_date: string;
    ist_today: string;
  }>(
    `SELECT p.route_started_at, p.route_ended_at, p.plan_date::text AS plan_date,
            to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS ist_today
     FROM public.route_plans AS p
     WHERE p.id = $1 AND p.mr_user_id = $2 AND p.status = 'PUBLISHED'`,
    [id, mrUserId],
  );
  const plan = rows[0];
  if (!plan) throw new RouteDayError("ROUTE_NOT_FOUND");

  // A replay of an already-created stop answers with that stop, whatever has happened to the route since.
  const { rows: existing } = await client.query<{ id: string; route_plan_id: string; sequence: number }>(
    "SELECT id, route_plan_id, sequence FROM public.route_plan_stops WHERE client_uuid = $1",
    [input.clientUuid],
  );
  if (existing[0]) {
    if (existing[0].route_plan_id !== id) throw new RouteDayError("CLIENT_UUID_CONFLICT");
    return { created: false, stopId: existing[0].id, sequence: Number(existing[0].sequence), targets: await loadAdHocTargets(client, existing[0].id) };
  }

  if (plan.plan_date !== plan.ist_today) throw new RouteDayError("NAVIGATION_NOT_TODAY");
  if (plan.route_started_at === null) throw new RouteDayError("ROUTE_NOT_STARTED");
  if (plan.route_ended_at !== null) throw new RouteDayError("ROUTE_ALREADY_ENDED");

  const doctorIds = input.targets.flatMap((t) => (t.doctor_id ? [t.doctor_id] : []));
  const chemistIds = input.targets.flatMap((t) => (t.chemist_id ? [t.chemist_id] : []));
  const { rows: inactive } = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM (
       SELECT status::text AS status FROM public.doctors WHERE id = ANY($1::uuid[])
       UNION ALL
       SELECT status::text AS status FROM public.chemists WHERE id = ANY($2::uuid[])
     ) AS e WHERE e.status <> 'ACTIVE'`,
    [doctorIds, chemistIds],
  );
  if ((inactive[0]?.n ?? 0) > 0) throw new RouteDayError("TARGET_NOT_ACTIVE");

  await lockKey(client, `ad-hoc-stop:${id}`);
  const { rows: stopRows } = await client.query<{ id: string; sequence: number }>(
    `INSERT INTO public.route_plan_stops (id, route_plan_id, sequence, origin, deviation_status, added_by, client_uuid)
     SELECT COALESCE($4::uuid, gen_random_uuid()), $1::uuid, COALESCE(MAX(s.sequence), 0) + 1, 'MR_AD_HOC'::public.stop_origin,
            'UNAPPROVED_DEVIATION'::public.deviation_status, $2::uuid, $3::uuid
     FROM public.route_plan_stops AS s WHERE s.route_plan_id = $1
     RETURNING id, sequence`,
    [id, mrUserId, input.clientUuid, input.stopId ?? null],
  );
  const stop = stopRows[0]!;

  await client.query(
    `INSERT INTO public.route_stop_targets (id, route_plan_stop_id, target_type, doctor_id, chemist_id, is_linked_chemist)
     SELECT COALESCE(u.target_id, gen_random_uuid()), $1::uuid, u.target_type::public.target_type, u.doctor_id,
            u.chemist_id, u.is_linked
     FROM unnest($2::uuid[], $3::text[], $4::uuid[], $5::uuid[], $6::boolean[])
       AS u(target_id, target_type, doctor_id, chemist_id, is_linked)`,
    [
      stop.id,
      input.targets.map((t) => t.route_stop_target_id ?? null),
      input.targets.map((t) => t.target_type),
      input.targets.map((t) => t.doctor_id ?? null),
      input.targets.map((t) => t.chemist_id ?? null),
      input.targets.map((t) => t.is_linked_chemist),
    ],
  );

  // Frozen Layer-1 form, LEAST(total_visit_count + 1, 9). A client-generated id (offline form) is kept.
  const { rows: targetRows } = await client.query<{ id: string; doctor_id: string | null; chemist_id: string | null }>(
    "SELECT id, doctor_id, chemist_id FROM public.route_stop_targets WHERE route_plan_stop_id = $1",
    [stop.id],
  );
  const formIdFor = (t: { doctor_id: string | null; chemist_id: string | null }) =>
    input.targets.find((x) => (x.doctor_id ?? null) === t.doctor_id && (x.chemist_id ?? null) === t.chemist_id)
      ?.questionnaire_instance_id ?? null;
  const { rowCount: formCount } = await client.query(
    `INSERT INTO public.questionnaire_instances
       (id, target_type, doctor_id, chemist_id, mr_user_id, route_plan_stop_id, visit_number, source_type,
        questions_snapshot, status)
     SELECT COALESCE(u.form_id, gen_random_uuid()), t.target_type, t.doctor_id, t.chemist_id, $2::uuid, s.id,
            v.visit_number, 'STATIC_BANK'::public.questionnaire_source_type, q.snapshot,
            'PENDING'::public.questionnaire_status
     FROM public.route_plan_stops AS s
     JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
     JOIN unnest($3::uuid[], $4::uuid[]) AS u(target_id, form_id) ON u.target_id = t.id
     LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
     LEFT JOIN public.chemists AS c ON c.id = t.chemist_id
     CROSS JOIN LATERAL (
       SELECT LEAST(COALESCE(d.total_visit_count, c.total_visit_count) + 1, 9) AS visit_number
     ) AS v
     CROSS JOIN LATERAL (
       SELECT jsonb_agg(
                jsonb_build_object(
                  'question_bank_id', qb.id, 'question_key', qb.question_key, 'question_text', qb.question_text,
                  'question_type', qb.question_type::text, 'options', qb.options, 'allow_other', qb.allow_other,
                  'is_required', qb.is_required, 'sort_order', qb.sort_order, 'layer', qb.layer)
                ORDER BY qb.sort_order, qb.id) AS snapshot
       FROM public.question_bank AS qb
       WHERE qb.target_type = t.target_type AND qb.layer = 1 AND qb.visit_number = v.visit_number AND qb.is_active
     ) AS q
     WHERE s.id = $1
       AND COALESCE(d.total_visit_count, c.total_visit_count) IS NOT NULL
       AND q.snapshot IS NOT NULL`,
    [stop.id, mrUserId, targetRows.map((t) => t.id), targetRows.map(formIdFor)],
  );
  if (formCount !== targetRows.length) throw new RouteDayError("QUESTION_BANK_INCOMPLETE");

  return { created: true, stopId: stop.id, sequence: Number(stop.sequence), targets: await loadAdHocTargets(client, stop.id) };
}
