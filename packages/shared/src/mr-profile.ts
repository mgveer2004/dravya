import { z } from "zod";
import { UserStatusSchema } from "./enums.ts";
import { MAX_MR_TARGET_EDITS, MonthYearSchema } from "./mr-insights.ts";
import { rangeRefinements } from "./reports.ts";

/**
 * GET /api/mrs/:mrId/profile?from=&to=   ASM, RBM, SENIOR_MANAGER, CEO (RLS + subtree scoped; MR 403)
 *
 * `from` / `to` are inclusive Asia/Kolkata route dates (`YYYY-MM-DD`), keyed by `route_plans.plan_date` like every
 * KPI report. Give both or neither: neither means the current IST month (the 1st through today).
 */
export const MrProfileParamsSchema = z.strictObject({ mrId: z.uuid() });
export type MrProfileParams = z.output<typeof MrProfileParamsSchema>;

export const MrProfileQuerySchema = rangeRefinements(
  z.strictObject({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  }),
).refine((q) => (q.from === undefined) === (q.to === undefined), {
  path: ["to"],
  message: "Give both `from` and `to`, or neither",
});
export type MrProfileQuery = z.output<typeof MrProfileQuerySchema>;

const count = z.number().int().nonnegative();

/* Response objects are `z.object` (unknown keys stripped, not rejected) so an installed app keeps parsing new fields. */
export const MrProfileAreaSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  zone_id: z.uuid().nullable(),
  /** Null when the Area is ungrouped or its Zone is outside the caller's view. */
  zone_name: z.string().nullable(),
  region_code: z.string().nullable(),
});
export type MrProfileArea = z.infer<typeof MrProfileAreaSchema>;

/**
 * Over `period`, Rule A: planned + approved / pending ad-hoc visits; REJECTED and INVALIDATED ad-hoc never count.
 *   planned_targets / planned_completed   ASM-planned targets only (as `kpi.planned` / `kpi.completed`)
 *   doctors_met / chemists_met            met (ON_SITE / SUBMITTED_VIA_WATERMARK) visits, one per route target
 *   pob_total_inr / pob_orders_count      the same visits priced by their latest form (team-summary / EOD parity)
 *   joint_visits_count                    stamped (JOINT_VISIT) Joint Visit cards; null for the CEO, who never sees them
 */
export const MrProfileMonthlySchema = z.object({
  planned_targets: count,
  planned_completed: count,
  doctors_met: count,
  chemists_met: count,
  total_visits_met: count,
  pob_total_inr: count,
  pob_orders_count: count,
  joint_visits_count: count.nullable(),
});
export type MrProfileMonthly = z.infer<typeof MrProfileMonthlySchema>;

const editCount = z.number().int().min(0).max(MAX_MR_TARGET_EDITS);

/** The `mr_monthly_targets` row of the period's month. `edits_remaining` = max(0, max_edits - edit_count). */
export const MrProfileTargetSchema = z.object({
  month_year: MonthYearSchema,
  pob_target: z.number().nonnegative(),
  doctor_call_target: count,
  chemist_call_target: count,
  edit_count: editCount,
  max_edits: z.number().int().positive(),
  edits_remaining: editCount,
  set_by_name: z.string(),
  updated_at: z.string(),
});
export type MrProfileTarget = z.infer<typeof MrProfileTargetSchema>;

export const MrProfileResponseSchema = z.object({
  mr: z.object({
    id: z.uuid(),
    full_name: z.string(),
    employee_code: z.string().nullable(),
    email: z.string(),
    phone: z.string(),
    status: UserStatusSchema,
    created_at: z.iso.datetime(),
  }),
  /** Currently assigned Areas, by code then name. */
  areas: z.array(MrProfileAreaSchema),
  /** ACTIVE doctors / chemists in the micro areas of the currently assigned Areas. */
  territory_counts: z.object({ doctors_count: count, chemists_count: count }),
  period: z.object({ from: z.iso.date(), to: z.iso.date() }),
  monthly: MrProfileMonthlySchema,
  /**
   * Set when `from` and `to` fall in the same `YYYY-MM` (any month, including next month): that month's target or
   * null. A period spanning months is always null. Optional so fixtures that predate it still parse.
   */
  target: MrProfileTargetSchema.nullable().optional(),
});
export type MrProfileResponse = z.infer<typeof MrProfileResponseSchema>;
