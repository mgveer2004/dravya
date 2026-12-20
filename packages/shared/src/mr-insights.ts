import { z } from "zod";

/**
 * Step 4.6 MR field insights.
 * GET /api/me/performance, GET /api/me/planner, PUT /api/asm/targets.
 * Every object is strict (unknown keys are rejected) except the target objects, which strip unknown keys.
 */

export const PLANNER_MAX_SPAN_DAYS = 62;

/** Current IST month plus the five months before it. */
export const PERFORMANCE_HISTORY_MONTHS = 6;

const MONTH_YEAR = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY_MS = 86_400_000;

export const MonthYearSchema = z.string().regex(MONTH_YEAR, "Expected YYYY-MM");
export type MonthYear = z.output<typeof MonthYearSchema>;

const DaySchema = z.iso.date();
const TierSchema = z.enum(["A", "B", "C"]);

export const ASSIGNED_ROUTE_STATUSES = ["ASSIGNED", "IN_PROGRESS", "COMPLETED"] as const;
export const AssignedRouteStatusSchema = z.enum(ASSIGNED_ROUTE_STATUSES);
export type AssignedRouteStatus = z.infer<typeof AssignedRouteStatusSchema>;

const moneySchema = z.number().nonnegative();
const countSchema = z.number().int().nonnegative();

const inclusiveSpanDays = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;

/** A target is set once, then changed at most this many times (all manager writers share the budget). */
export const MAX_MR_TARGET_EDITS = 3;

const editCountSchema = z.number().int().min(0).max(MAX_MR_TARGET_EDITS);

/**
 * The monthly target an ASM (or a manager above them) set for one MR. Null when none exists.
 * `z.object` (unknown keys stripped) so installed apps keep parsing additive fields; `editCount` is optional for
 * clients and fixtures that predate it.
 */
export const MrMonthlyTargetSchema = z.object({
  monthYear: MonthYearSchema,
  pobTarget: moneySchema,
  doctorCallTarget: countSchema,
  chemistCallTarget: countSchema,
  setByName: z.string().trim().min(1),
  editCount: editCountSchema.optional(),
});
export type MrMonthlyTarget = z.output<typeof MrMonthlyTargetSchema>;

export const MrPerformanceMetricsSchema = z.strictObject({
  doctorsMet: countSchema,
  doctorsPlanned: countSchema,
  chemistsMet: countSchema,
  chemistsPlanned: countSchema,
  coreDoctorsMet: countSchema,
  coreDoctorsTotal: countSchema,
  totalPob: moneySchema,
  activeFieldDays: countSchema,
  avgDoctorCallsPerDay: moneySchema,
  samplesDistributed: countSchema,
});
export type MrPerformanceMetrics = z.output<typeof MrPerformanceMetricsSchema>;

export const MrTerritoryBreakdownSchema = z.strictObject({
  territoryId: z.uuid(),
  territoryName: z.string().trim().min(1),
  doctorsMet: countSchema,
  chemistsMet: countSchema,
  totalPob: moneySchema,
});
export type MrTerritoryBreakdown = z.output<typeof MrTerritoryBreakdownSchema>;

/**
 * GET /api/me/performance?period=month|today&month=YYYY-MM[&compare=false]
 * `compare` defaults to true. `compare=false` skips the month-over-month scans and answers with
 * `MrPerformanceUncomparedResponseSchema` (`comparison: null`).
 */
export const MrPerformanceQuerySchema = z.strictObject({
  period: z.enum(["month", "today"]),
  month: MonthYearSchema.optional(),
  compare: z.enum(["true", "false"]).optional(),
});
export type MrPerformanceQuery = z.output<typeof MrPerformanceQuerySchema>;

export const PerformanceTrendSchema = z.enum(["UP", "DOWN", "FLAT", "NO_BASELINE"]);
export type PerformanceTrend = z.output<typeof PerformanceTrendSchema>;

/**
 * Selected month against the calendar month before it.
 * Percents are whole numbers. They are null when the previous base is 0 so the API never divides by zero.
 */
export const MrPerformanceComparisonSchema = z.strictObject({
  previousMonthYear: MonthYearSchema,
  previousPob: moneySchema,
  previousDoctorsMet: countSchema,
  previousChemistsMet: countSchema,
  pobDeltaPercent: z.number().int().nullable(),
  doctorsDeltaPercent: z.number().int().nullable(),
  trend: PerformanceTrendSchema,
});
export type MrPerformanceComparison = z.output<typeof MrPerformanceComparisonSchema>;

export const MrPerformanceResponseSchema = z.strictObject({
  period: z.enum(["month", "today"]),
  monthYear: MonthYearSchema,
  target: MrMonthlyTargetSchema.nullable(),
  metrics: MrPerformanceMetricsSchema,
  territoryBreakdown: z.array(MrTerritoryBreakdownSchema),
  comparison: MrPerformanceComparisonSchema,
});
export type MrPerformanceResponse = z.output<typeof MrPerformanceResponseSchema>;

/** The `compare=false` body: identical, except that no comparison was computed. */
export const MrPerformanceUncomparedResponseSchema = MrPerformanceResponseSchema.extend({
  comparison: z.null(),
});
export type MrPerformanceUncomparedResponse = z.output<typeof MrPerformanceUncomparedResponseSchema>;

export const MrPlannerDoctorPreviewSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1),
  clinicName: z.string().nullable(),
  isCore: z.boolean(),
  tier: TierSchema.nullable(),
});
export type MrPlannerDoctorPreview = z.output<typeof MrPlannerDoctorPreviewSchema>;

export const MrPlannerChemistPreviewSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1),
  shopName: z.string().trim().min(1),
});
export type MrPlannerChemistPreview = z.output<typeof MrPlannerChemistPreviewSchema>;

export const MrPlannerRouteSchema = z.strictObject({
  date: DaySchema,
  routeId: z.uuid(),
  territoryId: z.uuid().nullable(),
  territoryName: z.string().trim().min(1).nullable(),
  status: AssignedRouteStatusSchema,
  isJointVisitDay: z.boolean(),
  doctorCount: countSchema,
  coreDoctorCount: countSchema,
  chemistCount: countSchema,
  doctors: z.array(MrPlannerDoctorPreviewSchema),
  chemists: z.array(MrPlannerChemistPreviewSchema),
});
export type MrPlannerRoute = z.output<typeof MrPlannerRouteSchema>;

/** GET /api/me/planner?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive, at most 62 days). */
export const MrPlannerQuerySchema = z
  .strictObject({
    from: DaySchema,
    to: DaySchema,
  })
  .refine((query) => query.to >= query.from, { path: ["to"], message: "`to` must not be before `from`" })
  .refine((query) => inclusiveSpanDays(query.from, query.to) <= PLANNER_MAX_SPAN_DAYS, {
    path: ["to"],
    message: `Range cannot exceed ${PLANNER_MAX_SPAN_DAYS} days`,
  });
export type MrPlannerQuery = z.output<typeof MrPlannerQuerySchema>;

export const MrPlannerResponseSchema = z.strictObject({
  from: DaySchema,
  to: DaySchema,
  routes: z.array(MrPlannerRouteSchema),
});
export type MrPlannerResponse = z.output<typeof MrPlannerResponseSchema>;

/**
 * PUT /api/asm/targets. The setter is the caller; clients cannot name them.
 * Only the current or next IST month is writable (400 TARGET_MONTH_NOT_EDITABLE). Omitted call targets are 0 on
 * create and keep the stored value on edit. Saving identical values is a free no-op; each real change spends one of
 * MAX_MR_TARGET_EDITS edits, after which a change is 409 TARGET_EDIT_LIMIT_REACHED.
 */
export const UpsertMrMonthlyTargetRequestSchema = z.strictObject({
  mrUserId: z.uuid(),
  monthYear: MonthYearSchema,
  pobTarget: z.number().min(0).max(9_999_999_999.99),
  doctorCallTarget: z.number().int().min(0).max(1_000_000).optional(),
  chemistCallTarget: z.number().int().min(0).max(1_000_000).optional(),
});
export type UpsertMrMonthlyTargetRequest = z.output<typeof UpsertMrMonthlyTargetRequestSchema>;

export const UpsertMrMonthlyTargetResponseSchema = z.object({
  target: z.object({
    mrUserId: z.uuid(),
    monthYear: MonthYearSchema,
    pobTarget: moneySchema,
    doctorCallTarget: countSchema,
    chemistCallTarget: countSchema,
    setByName: z.string().trim().min(1),
    editCount: editCountSchema.optional(),
  }),
});
export type UpsertMrMonthlyTargetResponse = z.output<typeof UpsertMrMonthlyTargetResponseSchema>;

function isMonthYear(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** `YYYY-MM` shifted by whole calendar months. Negative `delta` walks backward. */
export function shiftMonthYear(monthYear: string, delta: number): string {
  if (!isMonthYear(monthYear) || !Number.isInteger(delta)) return monthYear;
  const absolute = Number(monthYear.slice(0, 4)) * 12 + (Number(monthYear.slice(5, 7)) - 1) + delta;
  const year = Math.floor(absolute / 12);
  const month = absolute - year * 12 + 1;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

/** Inclusive window `[current IST month − 5 months, current IST month]`. */
export function performanceHistoryBounds(currentMonthYear: string): { oldest: string; newest: string } {
  return {
    oldest: shiftMonthYear(currentMonthYear, 1 - PERFORMANCE_HISTORY_MONTHS),
    newest: currentMonthYear,
  };
}

export function isPerformanceMonthAllowed(monthYear: string, currentMonthYear: string): boolean {
  if (!isMonthYear(monthYear) || !isMonthYear(currentMonthYear)) return false;
  const { oldest, newest } = performanceHistoryBounds(currentMonthYear);
  return monthYear >= oldest && monthYear <= newest;
}

export type PerformanceComparisonInput = {
  monthYear: string;
  totalPob: number;
  doctorsMet: number;
  previousPob: number;
  previousDoctorsMet: number;
  previousChemistsMet: number;
};

function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

function direction(current: number, previous: number): Exclude<PerformanceTrend, "NO_BASELINE"> {
  if (current > previous) return "UP";
  if (current < previous) return "DOWN";
  return "FLAT";
}

/**
 * POB decides the trend. When both months have zero POB, doctor calls decide.
 * No previous POB and no previous doctor or chemist calls is `NO_BASELINE`.
 */
export function buildPerformanceComparison(input: PerformanceComparisonInput): MrPerformanceComparison {
  const previousCalls = input.previousDoctorsMet + input.previousChemistsMet;
  const trend: PerformanceTrend =
    input.previousPob === 0 && previousCalls === 0
      ? "NO_BASELINE"
      : input.previousPob === 0 && input.totalPob === 0
        ? direction(input.doctorsMet, input.previousDoctorsMet)
        : direction(input.totalPob, input.previousPob);
  return {
    previousMonthYear: shiftMonthYear(input.monthYear, -1),
    previousPob: input.previousPob,
    previousDoctorsMet: input.previousDoctorsMet,
    previousChemistsMet: input.previousChemistsMet,
    pobDeltaPercent: percentChange(input.totalPob, input.previousPob),
    doctorsDeltaPercent: percentChange(input.doctorsMet, input.previousDoctorsMet),
    trend,
  };
}
