import {
  AdHocStopParamsSchema,
  CreateAdHocStopRequestSchema,
  CreateRoutePlanRequestSchema,
  EndRouteParamsSchema,
  EndRouteRequestSchema,
  istDateOf,
  ListRoutePlansQuerySchema,
  RoutePlanParamsSchema,
  routeWeekStart,
  StartNavigationParamsSchema,
  StartNavigationRequestSchema,
  UpdateRoutePlanRequestSchema,
  type Role,
  type RouteDayType,
  type RouteStopInput,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { isPgError, type DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { readPublication } from "../realtime/queries.ts";
import { newEffects, type LivePublication, type LivePublisher } from "../realtime/types.ts";
import { LINK_TIER_ORDER_SQL } from "./entity-links.ts";
import { notifyAdHocStop } from "./ad-hoc-notify.ts";
import { addAdHocStopForMr, endRouteForMr, RouteDayError, type RouteDayErrorCode } from "./route-day.ts";
import { toPage, translateDbError, uuidCursor } from "./territory-common.ts";

/**
 * Step 3C weekly route planner (drizzle/0001 RLS + 0010 guards).
 *
 * Authorization is RLS first (route_plans_* policies decide who can see / write which rows); the handlers
 * add the product rules on top: direct-report checks for the ASM, "MRs never see drafts", the IST cutoff
 * pre-checks (the 0010 triggers remain the authority) and the idempotent question freeze at Start Navigation.
 */

export type RouteDeps = { sessions: Sessions; publisher?: LivePublisher };

const ASM_ONLY: readonly Role[] = ["ASM"];
const MR_ONLY: readonly Role[] = ["MR"];

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The 0010 triggers raise SQLSTATE 42501 with one of these machine-readable messages. */
const TRIGGER_ERRORS: Readonly<Record<string, HttpError>> = {
  ROUTE_LOCKED: new HttpError(409, "ROUTE_LOCKED"),
  ROUTE_NOT_WORKDAY: new HttpError(409, "ROUTE_NOT_WORKDAY"),
  TARGET_NOT_IN_MR_AREA: new HttpError(400, "TARGET_NOT_IN_MR_AREA"),
  NAVIGATION_NOT_TODAY: new HttpError(409, "NAVIGATION_NOT_TODAY"),
  NAVIGATION_NOT_STARTED: new HttpError(409, "NAVIGATION_NOT_STARTED"),
  QUESTIONNAIRE_VISIT_MISMATCH: new HttpError(409, "QUESTIONNAIRE_VISIT_MISMATCH"),
  TARGET_ALREADY_ON_ROUTE: new HttpError(409, "TARGET_ALREADY_ON_ROUTE"),
  ROUTE_LIFECYCLE_LOCKED: new HttpError(409, "ROUTE_LIFECYCLE_LOCKED"),
  ROUTE_NOT_STARTED: new HttpError(409, "ROUTE_NOT_STARTED"),
  OCCURRED_AT_IN_FUTURE: new HttpError(400, "OCCURRED_AT_IN_FUTURE"),
};

const ROUTE_DAY_ERRORS: Readonly<Record<RouteDayErrorCode, HttpError>> = {
  ROUTE_NOT_FOUND: new HttpError(404, "ROUTE_NOT_FOUND"),
  ROUTE_NOT_STARTED: new HttpError(409, "ROUTE_NOT_STARTED"),
  ROUTE_ALREADY_ENDED: new HttpError(409, "ROUTE_ALREADY_ENDED"),
  NAVIGATION_NOT_TODAY: new HttpError(409, "NAVIGATION_NOT_TODAY"),
  OCCURRED_AT_IN_FUTURE: new HttpError(400, "OCCURRED_AT_IN_FUTURE"),
  CLIENT_UUID_CONFLICT: new HttpError(409, "CLIENT_UUID_CONFLICT"),
  TARGET_NOT_ACTIVE: new HttpError(400, "TARGET_NOT_ACTIVE"),
  QUESTION_BANK_INCOMPLETE: new HttpError(409, "QUESTION_BANK_INCOMPLETE"),
};

const AD_HOC_ERRORS: Readonly<Record<string, HttpError>> = {
  route_plan_stops_pkey: new HttpError(409, "CLIENT_UUID_CONFLICT"),
  route_stop_targets_pkey: new HttpError(409, "CLIENT_UUID_CONFLICT"),
  route_plan_stops_client_uuid_unique: new HttpError(409, "CLIENT_UUID_CONFLICT"),
  route_stop_targets_stop_doctor_key: new HttpError(400, "DUPLICATE_TARGET_IN_STOP"),
};

const DB_ERRORS: Readonly<Record<string, HttpError>> = {
  route_plans_mr_date_key: new HttpError(409, "ROUTE_ALREADY_EXISTS"),
  route_plans_joint_visit_consistency: new HttpError(400, "JOINT_VISIT_REQUIRES_WORKDAY"),
  route_plan_stops_plan_sequence_key: new HttpError(409, "ROUTE_SEQUENCE_CONFLICT"),
  route_stop_targets_stop_doctor_key: new HttpError(400, "DUPLICATE_TARGET_IN_STOP"),
  route_stop_targets_stop_chemist_key: new HttpError(400, "DUPLICATE_TARGET_IN_STOP"),
};

/** Trigger rejections and constraint violations become 400 / 409 codes, never a 500. */
function routeError(err: unknown, extra: Readonly<Record<string, HttpError>> = {}): unknown {
  if (err instanceof RouteDayError) return ROUTE_DAY_ERRORS[err.code];
  if (isPgError(err, "42501")) {
    const mapped = TRIGGER_ERRORS[err.message];
    if (mapped) return mapped;
  }
  return translateDbError(err, { ...DB_ERRORS, ...extra });
}

/* -------------------------------------------------------------------------- */
/* Read model                                                                 */
/* -------------------------------------------------------------------------- */

type PlanRow = {
  id: string;
  mr_user_id: string;
  mr_full_name: string | null;
  mr_employee_code: string | null;
  planned_by: string;
  plan_date: string;
  week_start_date: string;
  day_type: string;
  status: string;
  is_joint_visit_day: boolean;
  joint_visit_asm_user_id: string | null;
  published_at: Date | string | null;
  route_started_at: Date | string | null;
  navigation_started_at: Date | string | null;
  route_ended_at: Date | string | null;
  eod_note: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

type StopRow = {
  id: string;
  route_plan_id: string;
  sequence: number;
  origin: string;
  status: string;
  deviation_status: string | null;
  arrived_at: Date | string | null;
  completed_at: Date | string | null;
  divert_reason: string | null;
};

type TargetRow = {
  id: string;
  route_plan_stop_id: string;
  target_type: string;
  doctor_id: string | null;
  chemist_id: string | null;
  is_linked_chemist: boolean;
  status: string;
  finished_at: Date | string | null;
  name: string | null;
  code: string | null;
  facility_type: string | null;
  clinic_name: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  total_visit_count: number | null;
  q_id: string | null;
  q_visit_number: number | null;
  q_source_type: string | null;
  q_status: string | null;
  q_questions: unknown;
  q_created_at: Date | string | null;
  q_submitted_at: Date | string | null;
  link_tier: string | null;
};

/** Explicit projection (no SELECT *): only fields the planner, dashboards and the mobile cache need. */
const PLAN_SELECT = `
  SELECT p.id, p.mr_user_id, mr.full_name AS mr_full_name, mr.employee_code AS mr_employee_code,
         p.planned_by, p.plan_date::text AS plan_date, p.week_start_date::text AS week_start_date,
         p.day_type::text AS day_type, p.status::text AS status, p.is_joint_visit_day, p.joint_visit_asm_user_id,
         p.published_at, p.route_started_at, p.navigation_started_at, p.route_ended_at, p.eod_note, p.created_at,
         p.updated_at
  FROM public.route_plans AS p
  LEFT JOIN public.users AS mr ON mr.id = p.mr_user_id`;

/** An MR never acts on (or even sees) an unpublished draft; everyone else sees what RLS allows. */
const visibleToRole = (roleParam: number) => `(p.status = 'PUBLISHED' OR $${roleParam}::text <> 'MR')`;

const STOP_SELECT = `
  SELECT s.id, s.route_plan_id, s.sequence, s.origin::text AS origin, s.status::text AS status,
         s.deviation_status::text AS deviation_status, s.arrived_at, s.completed_at, s.divert_reason
  FROM public.route_plan_stops AS s
  WHERE s.route_plan_id = ANY($1::uuid[])
  ORDER BY s.route_plan_id, s.sequence`;

const TARGET_SELECT = `
  SELECT t.id, t.route_plan_stop_id, t.target_type::text AS target_type, t.doctor_id, t.chemist_id,
         t.is_linked_chemist, t.status::text AS status, t.finished_at,
         COALESCE(d.full_name, c.name) AS name, COALESCE(d.code, c.code) AS code,
         d.facility_type::text AS facility_type, d.clinic_name, COALESCE(d.address, c.address) AS address,
         COALESCE(d.latitude, c.latitude) AS latitude, COALESCE(d.longitude, c.longitude) AS longitude,
         COALESCE(d.total_visit_count, c.total_visit_count) AS total_visit_count,
         q.id AS q_id, q.visit_number AS q_visit_number, q.source_type::text AS q_source_type,
         q.status::text AS q_status, q.questions_snapshot AS q_questions,
         q.created_at AS q_created_at, q.submitted_at AS q_submitted_at,
         lt.link_tier
  FROM public.route_stop_targets AS t
  LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
  LEFT JOIN public.chemists AS c ON c.id = t.chemist_id
  LEFT JOIN public.questionnaire_instances AS q
    ON q.route_plan_stop_id = t.route_plan_stop_id
   AND q.doctor_id IS NOT DISTINCT FROM t.doctor_id
   AND q.chemist_id IS NOT DISTINCT FROM t.chemist_id
  -- A linked chemist rides on its doctor's stop: its tier comes from the ACTIVE doctor_chemist_links row to a
  -- doctor of the same stop (best tier when the stop holds several doctors).
  LEFT JOIN LATERAL (
    SELECT l.link_tier
    FROM public.doctor_chemist_links AS l
    JOIN public.route_stop_targets AS dt
      ON dt.route_plan_stop_id = t.route_plan_stop_id AND dt.doctor_id = l.doctor_id
    WHERE t.is_linked_chemist AND l.chemist_id = t.chemist_id AND l.status = 'ACTIVE'
    ORDER BY ${LINK_TIER_ORDER_SQL("l.link_tier")}
    LIMIT 1
  ) AS lt ON true
  WHERE t.route_plan_stop_id = ANY($1::uuid[])
  ORDER BY t.route_plan_stop_id, (t.target_type = 'DOCTOR') DESC, ${LINK_TIER_ORDER_SQL("lt.link_tier")}, t.created_at, t.id`;

/**
 * The "joint visit with ASM today" day flag is shown to the MR (so they can meet up), the owning ASM and the
 * subtree RBM / Senior Manager. It is omitted for the CEO. (Joint-visit cards, ASM GPS proof and coaching notes
 * are separate, stricter silos and never travel through this endpoint.)
 */
const canSeeJointVisit = (role: Role) => role === "MR" || role === "ASM" || role === "RBM" || role === "SENIOR_MANAGER";

const toTargetDto = (row: TargetRow) => ({
  id: row.id,
  target_type: row.target_type,
  doctor_id: row.doctor_id,
  chemist_id: row.chemist_id,
  is_linked_chemist: row.is_linked_chemist,
  link_tier: row.link_tier,
  status: row.status,
  finished_at: row.finished_at,
  name: row.name,
  code: row.code,
  facility_type: row.facility_type,
  clinic_name: row.clinic_name,
  address: row.address,
  latitude: row.latitude,
  longitude: row.longitude,
  total_visit_count: row.total_visit_count,
  questionnaire: row.q_id
    ? {
        id: row.q_id,
        visit_number: row.q_visit_number,
        source_type: row.q_source_type,
        status: row.q_status,
        questions: row.q_questions,
        created_at: row.q_created_at,
        submitted_at: row.q_submitted_at,
      }
    : null,
});

/** Loads stops, targets and frozen questionnaires for a set of already-authorized plan rows. */
async function hydrate(client: DbClient, plans: readonly PlanRow[], role: Role) {
  if (plans.length === 0) return [];

  const { rows: stops } = await client.query<StopRow>(STOP_SELECT, [plans.map((p) => p.id)]);
  const targetsByStop = new Map<string, ReturnType<typeof toTargetDto>[]>();
  if (stops.length > 0) {
    const { rows: targets } = await client.query<TargetRow>(TARGET_SELECT, [stops.map((s) => s.id)]);
    for (const target of targets) {
      const list = targetsByStop.get(target.route_plan_stop_id) ?? [];
      list.push(toTargetDto(target));
      targetsByStop.set(target.route_plan_stop_id, list);
    }
  }

  const stopsByPlan = new Map<string, unknown[]>();
  for (const stop of stops) {
    const list = stopsByPlan.get(stop.route_plan_id) ?? [];
    list.push({
      id: stop.id,
      sequence: stop.sequence,
      origin: stop.origin,
      status: stop.status,
      deviation_status: stop.deviation_status,
      arrived_at: stop.arrived_at,
      completed_at: stop.completed_at,
      divert_reason: stop.divert_reason,
      targets: targetsByStop.get(stop.id) ?? [],
    });
    stopsByPlan.set(stop.route_plan_id, list);
  }

  return plans.map((row) => ({
    id: row.id,
    mr: { id: row.mr_user_id, full_name: row.mr_full_name, employee_code: row.mr_employee_code },
    planned_by_user_id: row.planned_by,
    plan_date: row.plan_date,
    week_start_date: row.week_start_date,
    day_type: row.day_type,
    status: row.status,
    ...(canSeeJointVisit(role)
      ? { is_joint_visit_day: row.is_joint_visit_day, joint_visit_asm_user_id: row.joint_visit_asm_user_id }
      : {}),
    published_at: row.published_at,
    route_started_at: row.route_started_at,
    navigation_started_at: row.navigation_started_at,
    route_ended_at: row.route_ended_at,
    /** The MR's End Route note for the ASM's EOD review (null until a manual End Route). */
    eod_note: row.eod_note,
    created_at: row.created_at,
    updated_at: row.updated_at,
    stops: stopsByPlan.get(row.id) ?? [],
  }));
}

async function loadRoute(client: DbClient, id: string, role: Role) {
  const { rows } = await client.query<PlanRow>(
    `${PLAN_SELECT} WHERE p.id = $1 AND ${visibleToRole(2)}`,
    [id, role],
  );
  return (await hydrate(client, rows, role))[0] ?? null;
}

/* -------------------------------------------------------------------------- */
/* Write helpers                                                              */
/* -------------------------------------------------------------------------- */

type OwnedPlan = {
  id: string;
  mr_user_id: string;
  plan_date: string;
  day_type: RouteDayType;
  status: string;
  is_joint_visit_day: boolean;
  ist_today: string;
};

/** The ASM's own direct MR's plan; anything else is the same 404 as a missing id (no oracle). */
async function loadOwnedPlan(client: DbClient, id: string, asmId: string): Promise<OwnedPlan> {
  const { rows } = await client.query<OwnedPlan>(
    `SELECT p.id, p.mr_user_id, p.plan_date::text AS plan_date, p.day_type::text AS day_type,
            p.status::text AS status, p.is_joint_visit_day,
            to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS ist_today
     FROM public.route_plans AS p
     JOIN public.users AS mr ON mr.id = p.mr_user_id
     WHERE p.id = $1 AND mr.manager_id = $2`,
    [id, asmId],
  );
  const plan = rows[0];
  if (!plan) throw new HttpError(404, "ROUTE_NOT_FOUND");
  return plan;
}

const assertNotLocked = (plan: Pick<OwnedPlan, "plan_date" | "ist_today">) => {
  if (plan.plan_date <= plan.ist_today) throw new HttpError(409, "ROUTE_LOCKED");
};

/** Inserts ASM_PLANNED stops (sequence = firstSequence + array index) and their targets. */
async function insertStops(
  client: DbClient,
  planId: string,
  actorId: string,
  stops: readonly RouteStopInput[],
  firstSequence: number,
): Promise<void> {
  if (stops.length === 0) return;

  const sequences = stops.map((_, index) => firstSequence + index);
  const { rows: inserted } = await client.query<{ id: string; sequence: number }>(
    `INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by)
     SELECT $1::uuid, seq, 'ASM_PLANNED'::public.stop_origin, $3::uuid
     FROM unnest($2::smallint[]) AS seq
     RETURNING id, sequence`,
    [planId, sequences, actorId],
  );
  const stopIdBySequence = new Map(inserted.map((row) => [Number(row.sequence), row.id]));

  const stopIds: string[] = [];
  const targetTypes: string[] = [];
  const doctorIds: (string | null)[] = [];
  const chemistIds: (string | null)[] = [];
  const linked: boolean[] = [];
  stops.forEach((stop, index) => {
    const stopId = stopIdBySequence.get(firstSequence + index);
    if (!stopId) throw new Error("Stop insert returned an unexpected sequence");
    for (const target of stop.targets) {
      stopIds.push(stopId);
      targetTypes.push(target.target_type);
      doctorIds.push(target.doctor_id ?? null);
      chemistIds.push(target.chemist_id ?? null);
      linked.push(target.is_linked_chemist);
    }
  });

  await client.query(
    `INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, chemist_id, is_linked_chemist)
     SELECT u.stop_id, u.target_type::public.target_type, u.doctor_id, u.chemist_id, u.is_linked
     FROM unnest($1::uuid[], $2::text[], $3::uuid[], $4::uuid[], $5::boolean[])
       AS u(stop_id, target_type, doctor_id, chemist_id, is_linked)`,
    [stopIds, targetTypes, doctorIds, chemistIds, linked],
  );
}

/* -------------------------------------------------------------------------- */
/* Routes                                                                     */
/* -------------------------------------------------------------------------- */

export function routePlanRoutes(deps: RouteDeps): RouteSpec[] {
  const { sessions } = deps;

  const createRoute: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(CreateRoutePlanRequestSchema, req.body);

    try {
      const route = await sessions.withSession(actor.userId, actor.role, async (client) => {
        // The ASM's own MR only; unknown ids and other teams' MRs are the same 403 (no oracle).
        const { rows: targets } = await client.query<{
          role: Role;
          status: string;
          manager_id: string | null;
          ist_today: string;
        }>(
          `SELECT role, status, manager_id, to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS ist_today
           FROM public.users WHERE id = $1`,
          [body.mr_user_id],
        );
        const mr = targets[0];
        if (!mr || mr.manager_id !== actor.userId) throw new HttpError(403, "MR_NOT_DIRECT_REPORT");
        if (mr.role !== "MR") throw new HttpError(400, "NOT_AN_MR");
        if (mr.status !== "ACTIVE") throw new HttpError(400, "MR_NOT_ACTIVE");
        assertNotLocked({ plan_date: body.plan_date, ist_today: mr.ist_today });

        const publish = body.publish;
        const joint = body.is_joint_visit_day;
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO public.route_plans
             (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, is_joint_visit_day,
              joint_visit_asm_user_id, published_at)
           VALUES ($1, $2, $3::date, $4::date, $5::public.route_day_type, $6::public.route_plan_status, $7, $8,
                   CASE WHEN $9::boolean THEN now() ELSE NULL END)
           RETURNING id`,
          [
            body.mr_user_id, actor.userId, body.plan_date, routeWeekStart(body.plan_date), body.day_type,
            publish ? "PUBLISHED" : "DRAFT", joint, joint ? actor.userId : null, publish,
          ],
        );
        const id = rows[0]!.id;
        await insertStops(client, id, actor.userId, body.stops, 1);
        return (await loadRoute(client, id, actor.role))!;
      });
      res.status(201).json({ route });
    } catch (err) {
      throw routeError(err);
    }
  };

  const updateRoute: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(RoutePlanParamsSchema, req.params);
    const body = parseInput(UpdateRoutePlanRequestSchema, req.body);

    try {
      const route = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const current = await loadOwnedPlan(client, id, actor.userId);
        assertNotLocked(current);

        const dayType = body.day_type ?? current.day_type;
        const goesNonWorkday = dayType !== "WORKDAY";
        if (goesNonWorkday && body.is_joint_visit_day === true) throw new HttpError(400, "JOINT_VISIT_REQUIRES_WORKDAY");
        if (goesNonWorkday && (body.stops?.length ?? 0) > 0) throw new HttpError(409, "ROUTE_NOT_WORKDAY");

        const joint = goesNonWorkday ? false : (body.is_joint_visit_day ?? current.is_joint_visit_day);
        const publish = body.publish ?? current.status === "PUBLISHED";

        const { rowCount } = await client.query(
          `UPDATE public.route_plans
           SET day_type = $2::public.route_day_type, is_joint_visit_day = $3, joint_visit_asm_user_id = $4::uuid,
               status = $5::public.route_plan_status,
               published_at = CASE WHEN $6::boolean THEN COALESCE(published_at, now()) ELSE NULL END,
               updated_at = now()
           WHERE id = $1`,
          [id, dayType, joint, joint ? actor.userId : null, publish ? "PUBLISHED" : "DRAFT", publish],
        );
        if (rowCount === 0) throw new HttpError(403, "FORBIDDEN");

        // A non-working day carries no stops, so switching to one clears whatever was planned.
        const replacement = body.stops ?? (goesNonWorkday && current.day_type === "WORKDAY" ? [] : undefined);
        if (replacement !== undefined) {
          // Reorders swap positions inside this transaction; the unique key is checked at COMMIT.
          await client.query("SET CONSTRAINTS public.route_plan_stops_plan_sequence_key DEFERRED");
          await client.query("DELETE FROM public.route_plan_stops WHERE route_plan_id = $1 AND origin = 'ASM_PLANNED'", [id]);
          const { rows: tail } = await client.query<{ last: number }>(
            "SELECT COALESCE(MAX(sequence), 0)::int AS last FROM public.route_plan_stops WHERE route_plan_id = $1",
            [id],
          );
          await insertStops(client, id, actor.userId, replacement, (tail[0]?.last ?? 0) + 1);
        }
        return (await loadRoute(client, id, actor.role))!;
      });
      res.status(200).json({ route });
    } catch (err) {
      throw routeError(err);
    }
  };

  const deleteRoute: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(RoutePlanParamsSchema, req.params);

    try {
      await sessions.withSession(actor.userId, actor.role, async (client) => {
        const current = await loadOwnedPlan(client, id, actor.userId);
        assertNotLocked(current);
        const { rowCount } = await client.query("DELETE FROM public.route_plans WHERE id = $1", [id]);
        if (rowCount === 0) throw new HttpError(403, "FORBIDDEN");
      });
      res.status(204).end();
    } catch (err) {
      throw routeError(err, { "23503": new HttpError(409, "ROUTE_HAS_ACTIVITY") });
    }
  };

  const listRoutes: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListRoutePlansQuerySchema, req.query);
    const cursor = uuidCursor(query.cursor);

    // Default window is the current IST Mon–Sun week; a lone bound opens a 7-day window around it.
    const from = query.from ?? (query.to ? addDays(query.to, -6) : routeWeekStart(istDateOf(new Date())));
    const to = query.to ?? addDays(from, 6);

    const { page, plans } = await sessions.withSession(userId, role, async (client) => {
      const result = await client.query<PlanRow>(
        `${PLAN_SELECT}
         WHERE p.plan_date BETWEEN $1::date AND $2::date
           AND ($3::uuid IS NULL OR p.mr_user_id = $3::uuid)
           AND ${visibleToRole(4)}
           AND ($5::uuid IS NULL OR (p.plan_date, p.id) > (SELECT x.plan_date, x.id FROM public.route_plans AS x WHERE x.id = $5::uuid))
         ORDER BY p.plan_date ASC, p.id ASC
         LIMIT $6`,
        [from, to, query.mrId ?? null, role, cursor, query.limit + 1],
      );
      const paged = toPage(result.rows, query.limit);
      return { page: paged, plans: await hydrate(client, paged.items, role) };
    });
    res.status(200).json({ from, to, items: plans, next_cursor: page.next_cursor });
  };

  const getRoute: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { id } = parseInput(RoutePlanParamsSchema, req.params);
    const route = await sessions.withSession(userId, role, (client) => loadRoute(client, id, role));
    if (!route) throw new HttpError(404, "ROUTE_NOT_FOUND");
    res.status(200).json({ route });
  };

  const startRoute: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(StartNavigationParamsSchema, req.params);
    parseInput(StartNavigationRequestSchema, req.body ?? {});

    try {
      const route = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows } = await client.query<{
          mr_user_id: string;
          plan_date: string;
          day_type: string;
          route_started_at: Date | null;
          navigation_started_at: Date | null;
          ist_today: string;
        }>(
          `SELECT p.mr_user_id, p.plan_date::text AS plan_date, p.day_type::text AS day_type,
                  p.route_started_at, p.navigation_started_at,
                  to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS ist_today
           FROM public.route_plans AS p
           WHERE p.id = $1 AND p.mr_user_id = $2 AND p.status = 'PUBLISHED'`,
          [id, actor.userId],
        );
        const plan = rows[0];
        if (!plan) throw new HttpError(404, "ROUTE_NOT_FOUND");
        if (plan.day_type !== "WORKDAY") throw new HttpError(409, "ROUTE_NOT_WORKDAY");
        if (plan.plan_date !== plan.ist_today) throw new HttpError(409, "NAVIGATION_NOT_TODAY");

        // Ghost-route guard: every planned (non-ad-hoc) target must still resolve to an ACTIVE doctor / chemist that
        // this MR's RLS session can see. A target hidden by RLS (Area unassigned or swapped after planning) or
        // deactivated since planning fails the start before anything is stamped or frozen (the throw rolls it back).
        const { rows: ghosts } = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n
           FROM public.route_plan_stops AS s
           JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
           LEFT JOIN public.doctors AS d ON d.id = t.doctor_id AND d.status::text = 'ACTIVE'
           LEFT JOIN public.chemists AS c ON c.id = t.chemist_id AND c.status::text = 'ACTIVE'
           WHERE s.route_plan_id = $1
             AND s.origin <> 'MR_AD_HOC'
             AND d.id IS NULL AND c.id IS NULL`,
          [id],
        );
        if ((ghosts[0]?.n ?? 0) > 0) {
          throw new HttpError(409, "ROUTE_TERRITORY_CHANGED", {
            message:
              "One or more planned doctors/chemists are no longer active in your assigned territory. Please ask your ASM to update the route.",
          });
        }

        // Both stamps are set once (COALESCE) and never rewritten, so a repeat call changes nothing.
        if (plan.route_started_at === null || plan.navigation_started_at === null) {
          const { rowCount } = await client.query(
            `UPDATE public.route_plans
             SET route_started_at = COALESCE(route_started_at, now()),
                 navigation_started_at = COALESCE(navigation_started_at, now()),
                 updated_at = now()
             WHERE id = $1`,
            [id],
          );
          if (rowCount === 0) throw new HttpError(403, "FORBIDDEN");
        }

        // Freeze LEAST(total_visit_count + 1, 9) Layer-1 questions for every planned target that has no
        // form yet. Ad-hoc stops are excluded: the device creates those on the fly. Re-running adds nothing.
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
          [id, actor.userId],
        );

        // A visible target still without a form means the question bank has no questions for its visit:
        // fail (and roll the start back) rather than hand the MR an incomplete offline bundle.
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
          [id],
        );
        if ((missing[0]?.n ?? 0) > 0) throw new HttpError(409, "QUESTION_BANK_INCOMPLETE");

        return (await loadRoute(client, id, actor.role))!;
      });
      res.status(200).json({ route });
    } catch (err) {
      throw routeError(err);
    }
  };

  /**
   * MR adds an ACTIVE doctor / chemist of an Area currently assigned to them to today's started route (see
   * addAdHocStopForMr). The stop is always an UNAPPROVED_DEVIATION until the direct ASM decides before 9:30 PM IST.
   * `client_uuid` (route_plan_stops.client_uuid) makes it idempotent.
   */
  const createAdHocStop: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(AdHocStopParamsSchema, req.params);
    const body = parseInput(CreateAdHocStopRequestSchema, req.body);

    try {
      const outcome = await sessions.withSession(actor.userId, actor.role, (client) =>
        addAdHocStopForMr(client, { mrUserId: actor.userId, routePlanId: id, clientUuid: body.client_uuid, targets: body.targets }),
      );

      if (outcome.created) await notifyAdHocStop(sessions, actor, id, outcome.stopId);

      res.status(outcome.created ? 201 : 200).json({
        stop_id: outcome.stopId,
        client_uuid: body.client_uuid,
        route_plan_id: id,
        sequence: outcome.sequence,
        origin: "MR_AD_HOC",
        deviation_status: "UNAPPROVED_DEVIATION",
        targets: outcome.targets,
      });
    } catch (err) {
      throw routeError(err, AD_HOC_ERRORS);
    }
  };

  /**
   * End Route (one-way, see endRouteForMr): requires the MR's day note, closes every still-PLANNED target as
   * EOD_AUTO_DIVERT (no Red Alert) and returns the EOD counts. A repeat call returns the same summary.
   */
  const endRoute: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(EndRouteParamsSchema, req.params);
    const body = parseInput(EndRouteRequestSchema, req.body ?? {});

    try {
      const result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const effects = newEffects();
        const out = await endRouteForMr(client, {
          mrUserId: actor.userId,
          routePlanId: id,
          requestedAt: body.ended_at,
          eodNote: body.eod_note,
          effects,
        });
        // The MR's dot flips to ROUTE_ENDED: read the snapshot now (this session sees the new stamp) and push it
        // only after COMMIT. Only the call that really ended the route publishes; a repeat call changes nothing.
        let publication: LivePublication | undefined;
        if (out.ended && deps.publisher) {
          const read = await readPublication(client, { mrUserId: actor.userId, alertIds: [] });
          publication = { position: read.position, alerts: [], cards: effects.cards };
        }
        return { ...out, publication };
      });
      if (result.publication) deps.publisher?.publish(result.publication);
      res.status(200).json({ route_plan_id: id, route_ended_at: result.endedAt, eod_note: result.eodNote, summary: result.summary });
    } catch (err) {
      throw routeError(err);
    }
  };

  const protectedFor = (roles: readonly Role[]) => ({ kind: "protected", roles }) as const;

  return [
    { method: "post", path: "/api/routes", access: protectedFor(ASM_ONLY), handlers: [createRoute] },
    { method: "get", path: "/api/routes", access: protectedFor(ALL_ROLES), handlers: [listRoutes] },
    { method: "get", path: "/api/routes/:id", access: protectedFor(ALL_ROLES), handlers: [getRoute] },
    { method: "patch", path: "/api/routes/:id", access: protectedFor(ASM_ONLY), handlers: [updateRoute] },
    { method: "delete", path: "/api/routes/:id", access: protectedFor(ASM_ONLY), handlers: [deleteRoute] },
    { method: "post", path: "/api/routes/:id/start", access: protectedFor(MR_ONLY), handlers: [startRoute] },
    { method: "post", path: "/api/routes/:id/ad-hoc-stops", access: protectedFor(MR_ONLY), handlers: [createAdHocStop] },
    { method: "post", path: "/api/routes/:id/end", access: protectedFor(MR_ONLY), handlers: [endRoute] },
  ];
}
