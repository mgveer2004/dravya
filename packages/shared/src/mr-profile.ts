import { z } from "zod";
import { UserStatusSchema } from "./enums.ts";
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
});
export type MrProfileResponse = z.infer<typeof MrProfileResponseSchema>;
