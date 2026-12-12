import type { MorningPrefetchPayload } from "../../api/read-models";

/** Target statuses that mean the doctor / chemist was met (ON_SITE + SUBMITTED_VIA_WATERMARK, i.e. `Met = Yes`). */
export const MET_TARGET_STATUSES: ReadonlySet<string> = new Set(["ON_SITE", "SUBMITTED_VIA_WATERMARK"]);

export type TodayMetrics = {
  /** Planned doctors met today. */
  doctorsMet: number;
  /** Planned doctors today. */
  doctorsPlanned: number;
  /** Chemists (independent + linked) met today. */
  chemistsMet: number;
};

export const EMPTY_TODAY_METRICS: TodayMetrics = { doctorsMet: 0, doctorsPlanned: 0, chemistsMet: 0 };

/**
 * "Today's Performance" numbers read straight from the cached route bundle (no invented figures). Only ASM-planned
 * stops count: unapproved MR ad-hoc deviations do not count toward KPIs until the ASM approves them. Zero when there
 * is no published workday for `todayIst`.
 */
export function resolveTodayMetrics(payload: MorningPrefetchPayload | null, todayIst: string): TodayMetrics {
  if (!payload || payload.ist_date !== todayIst) return EMPTY_TODAY_METRICS;
  const plan = payload.route_plans.find((p) => p.plan_date === todayIst && p.status === "PUBLISHED" && p.day_type === "WORKDAY");
  if (!plan) return EMPTY_TODAY_METRICS;

  const targets = plan.stops.filter((stop) => stop.origin !== "MR_AD_HOC").flatMap((stop) => stop.targets);
  const doctors = targets.filter((t) => t.target_type === "DOCTOR");
  const chemists = targets.filter((t) => t.target_type === "CHEMIST");
  return {
    doctorsPlanned: doctors.length,
    doctorsMet: doctors.filter((t) => MET_TARGET_STATUSES.has(t.status)).length,
    chemistsMet: chemists.filter((t) => MET_TARGET_STATUSES.has(t.status)).length,
  };
}
