import type { MorningPrefetchPayload } from "../../api/read-models";
import { projectRoute } from "../../home/mr-home-state";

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
 * "Today's Performance" numbers from the same visit rows as Home and Today's Summary (projectRoute). Only
 * ASM-planned stops count: unapproved MR ad-hoc deviations do not count toward KPIs until the ASM approves them.
 * Doctors (N) and X / N Doctor Visits are that doctor-row count. Zero when there is no published workday for `todayIst`.
 */
export function resolveTodayMetrics(payload: MorningPrefetchPayload | null, todayIst: string): TodayMetrics {
  if (!payload || payload.ist_date !== todayIst) return EMPTY_TODAY_METRICS;
  const plan = payload.route_plans.find((p) => p.plan_date === todayIst && p.status === "PUBLISHED" && p.day_type === "WORKDAY");
  if (!plan) return EMPTY_TODAY_METRICS;

  const projected = projectRoute(plan, payload.entity_details);
  return { doctorsPlanned: projected.doctorCount, doctorsMet: projected.doctorsMet, chemistsMet: projected.chemistsMet };
}
