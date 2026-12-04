import { z } from "zod";
import { CursorPaginationQuerySchema } from "./pagination.ts";

/**
 * Private "My Planner" (Step 3C, user_calendar_events): a personal diary for every role (MR, ASM, RBM,
 * SENIOR_MANAGER, CEO). Strictly self-scoped by RLS (`user_id = app.current_user_id()` on every command), so
 * there is no user id anywhere in these contracts, and no hierarchy, CEO, export, or AI access.
 *
 * Every object is strict: unknown keys (user_id, id, created_at, …) → 400.
 */

export const PLANNER_LIST_MAX_RANGE_DAYS = 366;

const DAY_MS = 86_400_000;

const plannerTitleSchema = z.string().trim().min(1).max(120);
const plannerNotesSchema = z.string().trim().max(2000);
const plannerInstantSchema = z.iso.datetime({ offset: true });

const endsNotBeforeStarts = (value: { starts_at?: string | undefined; ends_at?: string | undefined }) =>
  value.starts_at === undefined || value.ends_at === undefined || Date.parse(value.ends_at) >= Date.parse(value.starts_at);
const RANGE_MESSAGE = { path: ["ends_at"], message: "`ends_at` must not be before `starts_at`" };

/** POST /api/my-planner */
export const CreatePlannerEventRequestSchema = z
  .strictObject({
    title: plannerTitleSchema,
    notes: plannerNotesSchema.optional(),
    starts_at: plannerInstantSchema,
    ends_at: plannerInstantSchema,
    is_all_day: z.boolean().default(false),
  })
  .refine(endsNotBeforeStarts, RANGE_MESSAGE);
export type CreatePlannerEventRequest = z.output<typeof CreatePlannerEventRequestSchema>;

/** PATCH /api/my-planner/:id. `notes: null` clears the notes. */
export const UpdatePlannerEventRequestSchema = z
  .strictObject({
    title: plannerTitleSchema.optional(),
    notes: plannerNotesSchema.nullable().optional(),
    starts_at: plannerInstantSchema.optional(),
    ends_at: plannerInstantSchema.optional(),
    is_all_day: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "Provide at least one field to change" })
  .refine(endsNotBeforeStarts, RANGE_MESSAGE);
export type UpdatePlannerEventRequest = z.output<typeof UpdatePlannerEventRequestSchema>;

/** `:id` of /api/my-planner/:id (PATCH, DELETE). */
export const PlannerEventParamsSchema = z.strictObject({ id: z.uuid() });
export type PlannerEventParams = z.output<typeof PlannerEventParamsSchema>;

/**
 * GET /api/my-planner?from=&to=&search=&limit=&cursor=
 * Returns events overlapping [from, to]; keyset-paginated by (starts_at, id).
 */
export const ListPlannerEventsQuerySchema = z
  .strictObject({
    from: plannerInstantSchema.optional(),
    to: plannerInstantSchema.optional(),
    limit: CursorPaginationQuerySchema.shape.limit,
    cursor: CursorPaginationQuerySchema.shape.cursor,
    search: CursorPaginationQuerySchema.shape.search,
  })
  .refine((q) => q.from === undefined || q.to === undefined || Date.parse(q.to) >= Date.parse(q.from), {
    path: ["to"],
    message: "`to` must not be before `from`",
  })
  .refine(
    (q) =>
      q.from === undefined ||
      q.to === undefined ||
      (Date.parse(q.to) - Date.parse(q.from)) / DAY_MS <= PLANNER_LIST_MAX_RANGE_DAYS,
    { path: ["to"], message: `Range cannot exceed ${PLANNER_LIST_MAX_RANGE_DAYS} days` },
  );
export type ListPlannerEventsQuery = z.output<typeof ListPlannerEventsQuerySchema>;

/**
 * Canonical Step 3E route: GET /api/calendar-events?from=&to=&search=&limit=&cursor=
 * Same contract as the My Planner list, except the `from` / `to` window is mandatory (and capped at
 * 366 days) so the collection is always bounded. `/api/my-planner` stays as a backward-compatible alias.
 */
export const ListCalendarEventsQuerySchema = z
  .strictObject({
    from: plannerInstantSchema,
    to: plannerInstantSchema,
    limit: CursorPaginationQuerySchema.shape.limit,
    cursor: CursorPaginationQuerySchema.shape.cursor,
    search: CursorPaginationQuerySchema.shape.search,
  })
  .refine((q) => Date.parse(q.to) >= Date.parse(q.from), {
    path: ["to"],
    message: "`to` must not be before `from`",
  })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / DAY_MS <= PLANNER_LIST_MAX_RANGE_DAYS, {
    path: ["to"],
    message: `Range cannot exceed ${PLANNER_LIST_MAX_RANGE_DAYS} days`,
  });
export type ListCalendarEventsQuery = z.output<typeof ListCalendarEventsQuerySchema>;
