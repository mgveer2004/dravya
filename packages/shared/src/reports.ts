import { z } from "zod";
import { CONTRADICTION_CODES, contradictionRuleOf } from "./contradictions.ts";
import { EodDetailSchema } from "./eod-report.ts";
import { CursorPaginationQuerySchema } from "./pagination.ts";

/**
 * Step 3E KPI reports (subtree-scoped by RLS + `app.my_subtree_user_ids()`).
 *
 *   GET /api/reports/mr-summary?mrId=&from=&to=      MR, ASM, RBM, SENIOR_MANAGER, CEO
 *   GET /api/reports/team-summary?asmId=&from=&to=   ASM, RBM, SENIOR_MANAGER, CEO
 *
 * `from` / `to` are inclusive Asia/Kolkata route dates (`YYYY-MM-DD`). Omitting both means today (IST); giving
 * only one means that single day. KPI days are keyed by `route_plans.plan_date`, so a visit always lands on the
 * route day it belongs to.
 */
export const REPORT_MAX_RANGE_DAYS = 366;

const reportDateSchema = z.iso.date();
const DAY_MS = 86_400_000;

/** Inclusive day count of an ISO date range. */
export const inclusiveDays = (from: string, to: string): number =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;

/** `to` never before `from`, and at most REPORT_MAX_RANGE_DAYS inclusive days; checked only when both are given. */
export const rangeRefinements = <T extends { from?: string | undefined; to?: string | undefined }>(schema: z.ZodType<T>) =>
  schema
    .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, {
      path: ["to"],
      message: "`to` must not be before `from`",
    })
    .refine((q) => q.from === undefined || q.to === undefined || inclusiveDays(q.from, q.to) <= REPORT_MAX_RANGE_DAYS, {
      path: ["to"],
      message: `Range cannot exceed ${REPORT_MAX_RANGE_DAYS} days`,
    });

export const MrSummaryQuerySchema = rangeRefinements(
  z.strictObject({
    mrId: z.uuid().optional(),
    from: reportDateSchema.optional(),
    to: reportDateSchema.optional(),
  }),
);
export type MrSummaryQuery = z.output<typeof MrSummaryQuerySchema>;

/** Per-MR rows are keyset-paginated by MR id; the per-ASM block and the totals always cover the whole scope. */
export const TeamSummaryQuerySchema = rangeRefinements(
  z.strictObject({
    asmId: z.uuid().optional(),
    from: reportDateSchema.optional(),
    to: reportDateSchema.optional(),
    limit: CursorPaginationQuerySchema.shape.limit,
    cursor: z.uuid().optional(),
  }),
);
export type TeamSummaryQuery = z.output<typeof TeamSummaryQuerySchema>;

/**
 * Route-target outcome counts for the scope and period.
 *   planned     published ASM-planned targets (ad-hoc stops are never "planned")
 *   completed   ON_SITE + SUBMITTED_VIA_WATERMARK
 *   still_planned  targets nobody closed yet
 *   ad_hoc_*    MR-created ad-hoc visits by the ASM's decision (rejected includes INVALIDATED)
 *   unanswered_warnings  met visits whose Section A has >= 3 of 5 "Did not get answer"
 */
export const KpiCountsSchema = z.strictObject({
  planned: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  did_not_meet: z.number().int().nonnegative(),
  mr_diverted: z.number().int().nonnegative(),
  left_without_submit: z.number().int().nonnegative(),
  eod_auto_divert: z.number().int().nonnegative(),
  still_planned: z.number().int().nonnegative(),
  ad_hoc_approved: z.number().int().nonnegative(),
  ad_hoc_pending: z.number().int().nonnegative(),
  ad_hoc_rejected: z.number().int().nonnegative(),
  unanswered_warnings: z.number().int().nonnegative(),
});
export type KpiCounts = z.infer<typeof KpiCountsSchema>;

export const KPI_COUNT_KEYS = Object.keys(KpiCountsSchema.shape) as ReadonlyArray<keyof KpiCounts>;

export const ChemistLifecycleCountsSchema = z.object({
  new_chemists: z.number().int().nonnegative(),
  existing_chemists: z.number().int().nonnegative(),
  /** Chemists whose `converted_to_existing_at` falls inside the period (NEW -> EXISTING). */
  converted_in_period: z.number().int().nonnegative(),
});
export type ChemistLifecycleCounts = z.infer<typeof ChemistLifecycleCountsSchema>;

const PersonSchema = z.strictObject({
  id: z.uuid(),
  full_name: z.string(),
  employee_code: z.string().nullable(),
});

/**
 * One SOFT_NUDGE code recorded on a met doctor form, for the manager's EOD coaching. Zero penalty: the form keeps
 * Q = 1, is not quarantined and costs nothing toward R or the KPIs. One note per (visit, code).
 */
export const CoachingNoteSchema = z.strictObject({
  visit_id: z.uuid(),
  visit_log_id: z.uuid(),
  doctor_id: z.uuid(),
  /** Null only when the doctor is no longer visible to the caller (e.g. the Area moved out of their territory). */
  doctor_name: z.string().nullable(),
  mr_id: z.uuid(),
  visit_stage: z.number().int().min(1).max(9),
  code: z.enum(CONTRADICTION_CODES).refine((code) => contradictionRuleOf(code)?.severity === "SOFT_NUDGE", {
    message: "Only SOFT_NUDGE codes are coaching notes",
  }),
  message: z.string().min(1),
  occurred_at: z.iso.datetime(),
});
export type CoachingNote = z.infer<typeof CoachingNoteSchema>;

export const MrSummaryResponseSchema = z.strictObject({
  from: reportDateSchema,
  to: reportDateSchema,
  /** The single MR the report is about, or null when it aggregates the caller's whole MR subtree. */
  mr: PersonSchema.nullable(),
  mr_count: z.number().int().nonnegative(),
  totals: KpiCountsSchema,
  days: z.array(KpiCountsSchema.extend({ date: reportDateSchema })),
  /**
   * Manager-only EOD coaching notes, oldest first. Present only when an ASM / RBM / SENIOR_MANAGER asks about one MR
   * (`?mrId=`) for one route day (`from` = `to`); never present when the caller is an MR or the CEO.
   */
  coaching_notes: z.array(CoachingNoteSchema).optional(),
  /** Single-day, single-MR EOD detail (see `eod-report.ts`); omitted on multi-day and whole-team reports. */
  eod_detail: EodDetailSchema.optional(),
});
export type MrSummaryResponse = z.infer<typeof MrSummaryResponseSchema>;

/*
 * Team-summary response objects are `z.object` (unknown keys stripped, not rejected) so an installed app keeps
 * parsing when the server adds fields. Only `kpi` stays strict: its keys are the CSV export's column contract.
 */
const TeamPersonSchema = z.object(PersonSchema.shape);

/**
 * Additive team-summary fields, kept beside `kpi` (never inside it). Optional so older servers still parse.
 *   doctors_met / chemists_met   `kpi.completed` split by target type (they always add up to it)
 *   pob_total_inr                whole rupees over met, non-INVALIDATED visits (latest form per target), as in EOD
 *   pob_orders_count             those met visits whose POB is > 0
 */
const TeamMixAndPobShape = {
  doctors_met: z.number().int().nonnegative().optional(),
  chemists_met: z.number().int().nonnegative().optional(),
  pob_total_inr: z.number().int().nonnegative().optional(),
  pob_orders_count: z.number().int().nonnegative().optional(),
};

export const TeamSummaryMrRowSchema = z.object({
  mr: TeamPersonSchema,
  asm_id: z.uuid().nullable(),
  assigned_area_count: z.number().int().nonnegative(),
  kpi: KpiCountsSchema,
  chemists: ChemistLifecycleCountsSchema,
  ...TeamMixAndPobShape,
  /** Latest of the MR's newest ping and newest route start / end, regardless of `from` / `to`; null if never active. */
  last_active_at: z.iso.datetime().nullable().optional(),
});

export const TeamSummaryAsmRowSchema = z.object({
  asm: TeamPersonSchema,
  mr_count: z.number().int().nonnegative(),
  kpi: KpiCountsSchema,
  chemists: ChemistLifecycleCountsSchema,
  ...TeamMixAndPobShape,
});

export const TeamSummaryResponseSchema = z.object({
  from: reportDateSchema,
  to: reportDateSchema,
  totals: z.object({ kpi: KpiCountsSchema, chemists: ChemistLifecycleCountsSchema, ...TeamMixAndPobShape }),
  asms: z.array(TeamSummaryAsmRowSchema),
  mrs: z.array(TeamSummaryMrRowSchema),
  next_cursor: z.uuid().nullable(),
});
export type TeamSummaryResponse = z.infer<typeof TeamSummaryResponseSchema>;
