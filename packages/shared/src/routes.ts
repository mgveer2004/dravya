import { z } from "zod";
import { RouteDayTypeSchema, TargetTypeSchema } from "./enums.ts";
import { CursorPaginationQuerySchema } from "./pagination.ts";

/**
 * ASM-planned weekly routes (Step 3C, drizzle/0001 + 0010).
 *
 * - Sunday is off by default (no plan = no route), but an ASM may explicitly plan a Sunday WORKDAY, LEAVE, etc.
 * - Only the MR's direct ASM plans (create / edit / reorder / delete). RBM, Senior Manager and CEO read their
 *   subtree; the MR reads their own routes and taps Start Navigation on today's route.
 * - The ASM may plan or change a route only while the current IST date is before the route date; the database
 *   locks it at 00:00:00 IST on the route date (`ROUTE_LOCKED`).
 * - A stop is one doctor (+ checked linked chemists) or one independent chemist; stop order is the array order
 *   (sequence 1..n is assigned by the server). Several stops / doctors may share one GPS pin.
 *
 * Every object is strict: unknown keys (planned_by, mr_user_id on update, sequence, status, route_started_at,
 * joint_visit_asm_user_id, …) → 400. The joint-visit ASM is always the calling ASM, derived server-side.
 */

export const ROUTE_TIMEZONE = "Asia/Kolkata";
export const ROUTE_MAX_STOPS_PER_PLAN = 40;
export const ROUTE_MAX_TARGETS_PER_STOP = 8;
export const ROUTE_LIST_MAX_RANGE_DAYS = 42;

/* -------------------------------------------------------------------------- */
/* IST date helpers (pure; the database stays the authority)                  */
/* -------------------------------------------------------------------------- */

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** Calendar date (yyyy-mm-dd) in IST for an instant. IST has no DST, so a fixed +05:30 offset is exact. */
export function istDateOf(instant: Date): string {
  return new Date(instant.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

const dateToUtcMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** ISO weekday of a yyyy-mm-dd date: 1 = Monday … 7 = Sunday. */
export function isoWeekday(date: string): number {
  const day = new Date(dateToUtcMs(date)).getUTCDay();
  return day === 0 ? 7 : day;
}

/** Monday of the week containing `date` (route_plans.week_start_date). */
export function routeWeekStart(date: string): string {
  return new Date(dateToUtcMs(date) - (isoWeekday(date) - 1) * DAY_MS).toISOString().slice(0, 10);
}

/** True once the ASM planning window is closed: `current_ist_date >= route_date`. */
export function isRouteLockedForAsm(planDate: string, now: Date = new Date()): boolean {
  return istDateOf(now) >= planDate;
}

/** True when the MR may start the route / navigation: `route_date = current_ist_date`. */
export function isRouteStartableToday(planDate: string, now: Date = new Date()): boolean {
  return istDateOf(now) === planDate;
}

/** The visit number whose 5 questions are frozen at Start Navigation: LEAST(total_visit_count + 1, 9). */
export function nextVisitNumber(totalVisitCount: number): number {
  return Math.min(totalVisitCount + 1, 9);
}

/* -------------------------------------------------------------------------- */
/* Stops                                                                      */
/* -------------------------------------------------------------------------- */

const routeDateSchema = z.iso.date();

/** One doctor or chemist inside a stop. */
export const RouteStopTargetInputSchema = z
  .strictObject({
    target_type: TargetTypeSchema,
    doctor_id: z.uuid().optional(),
    chemist_id: z.uuid().optional(),
    /** A chemist checked as "linked" to the stop's doctor; independent chemists leave this false. */
    is_linked_chemist: z.boolean().default(false),
  })
  .refine(
    (t) => (t.target_type === "DOCTOR" ? t.doctor_id !== undefined && t.chemist_id === undefined : t.chemist_id !== undefined && t.doctor_id === undefined),
    { message: "A DOCTOR target needs doctor_id only; a CHEMIST target needs chemist_id only" },
  )
  .refine((t) => !t.is_linked_chemist || t.target_type === "CHEMIST", {
    message: "Only a CHEMIST target can be a linked chemist",
  });
export type RouteStopTargetInput = z.output<typeof RouteStopTargetInputSchema>;

/** One planned stop. Its position in `stops` is its sequence. */
export const RouteStopInputSchema = z
  .strictObject({
    targets: z.array(RouteStopTargetInputSchema).min(1).max(ROUTE_MAX_TARGETS_PER_STOP),
  })
  .refine(
    (stop) => {
      const ids = stop.targets.map((t) => t.doctor_id ?? t.chemist_id);
      return new Set(ids).size === ids.length;
    },
    { message: "A doctor or chemist can appear only once in a stop" },
  );
export type RouteStopInput = z.output<typeof RouteStopInputSchema>;

const routeStopsSchema = z
  .array(RouteStopInputSchema)
  .max(ROUTE_MAX_STOPS_PER_PLAN)
  .refine(
    (stops) => {
      const ids = stops.flatMap((s) => s.targets.map((t) => t.doctor_id ?? t.chemist_id));
      return new Set(ids).size === ids.length;
    },
    { message: "A doctor or chemist can be planned only once per day" },
  );

/* -------------------------------------------------------------------------- */
/* Create / update a daily route plan                                         */
/* -------------------------------------------------------------------------- */

/**
 * POST /api/routes (ASM). One MR, one day. `publish: true` makes it visible to the MR (status PUBLISHED);
 * `false` keeps a DRAFT only the ASM's subtree can see. Defaults to WORKDAY, no joint visit.
 */
export const CreateRoutePlanRequestSchema = z
  .strictObject({
    mr_user_id: z.uuid(),
    plan_date: routeDateSchema,
    day_type: RouteDayTypeSchema.default("WORKDAY"),
    is_joint_visit_day: z.boolean().default(false),
    publish: z.boolean().default(true),
    stops: routeStopsSchema.default([]),
  })
  .refine((p) => p.day_type === "WORKDAY" || p.stops.length === 0, {
    path: ["stops"],
    message: "Leave / holiday / training days carry no stops",
  })
  .refine((p) => p.day_type === "WORKDAY" || !p.is_joint_visit_day, {
    path: ["is_joint_visit_day"],
    message: "Only a working day can be a joint visit day",
  });
export type CreateRoutePlanRequest = z.output<typeof CreateRoutePlanRequestSchema>;

/**
 * PATCH /api/routes/:id (ASM, before 00:00 IST on the route date). `stops`, when present, replaces the whole
 * ordered list (this is also how stops are added, removed, and reordered). The MR and the date are fixed;
 * to move a day, delete the plan and create another.
 */
export const UpdateRoutePlanRequestSchema = z
  .strictObject({
    day_type: RouteDayTypeSchema.optional(),
    is_joint_visit_day: z.boolean().optional(),
    publish: z.boolean().optional(),
    stops: routeStopsSchema.optional(),
  })
  .refine((p) => Object.values(p).some((v) => v !== undefined), { message: "Provide at least one field to change" })
  .refine((p) => p.day_type === undefined || p.day_type === "WORKDAY" || (p.stops ?? []).length === 0, {
    path: ["stops"],
    message: "Leave / holiday / training days carry no stops",
  })
  .refine((p) => p.day_type === undefined || p.day_type === "WORKDAY" || p.is_joint_visit_day !== true, {
    path: ["is_joint_visit_day"],
    message: "Only a working day can be a joint visit day",
  });
export type UpdateRoutePlanRequest = z.output<typeof UpdateRoutePlanRequestSchema>;

/** `:id` of /api/routes/:id (GET, PATCH, DELETE). */
export const RoutePlanParamsSchema = z.strictObject({ id: z.uuid() });
export type RoutePlanParams = z.output<typeof RoutePlanParamsSchema>;

/* -------------------------------------------------------------------------- */
/* List weekly / date-range routes                                            */
/* -------------------------------------------------------------------------- */

/**
 * GET /api/routes?mrId=&from=&to=&limit=&cursor=
 * Everything optional: an MR defaults to their own routes, a manager to their whole subtree; the API
 * defaults the window to the current IST week. Keyset-paginated by (plan_date, id).
 */
export const ListRoutePlansQuerySchema = z
  .strictObject({
    mrId: z.uuid().optional(),
    from: routeDateSchema.optional(),
    to: routeDateSchema.optional(),
    limit: CursorPaginationQuerySchema.shape.limit,
    cursor: CursorPaginationQuerySchema.shape.cursor,
  })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, {
    path: ["to"],
    message: "`to` must not be before `from`",
  })
  .refine(
    (q) =>
      q.from === undefined ||
      q.to === undefined ||
      (dateToUtcMs(q.to) - dateToUtcMs(q.from)) / DAY_MS < ROUTE_LIST_MAX_RANGE_DAYS,
    { path: ["to"], message: `Range cannot exceed ${ROUTE_LIST_MAX_RANGE_DAYS} days` },
  );
export type ListRoutePlansQuery = z.output<typeof ListRoutePlansQuerySchema>;

/* -------------------------------------------------------------------------- */
/* Start Navigation                                                           */
/* -------------------------------------------------------------------------- */

/**
 * POST /api/routes/:id/start (MR, only when route_date = current IST date). Marks the route IN_PROGRESS and
 * freezes, per stop target, the LEAST(total_visit_count + 1, 9) visit questions into
 * questionnaire_instances.questions_snapshot. Nothing is client-supplied: an empty body is the only valid body.
 */
export const StartNavigationParamsSchema = RoutePlanParamsSchema;
export type StartNavigationParams = z.output<typeof StartNavigationParamsSchema>;
export const StartNavigationRequestSchema = z.strictObject({});
export type StartNavigationRequest = z.output<typeof StartNavigationRequestSchema>;
