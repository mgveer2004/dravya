import type { RoutePlan } from "../../api/read-models";
import { addIstDays } from "../../utils/ist-date";

/** How many days after today the read-only schedule looks ahead. */
export const UPCOMING_DAYS = 7;

export type UpcomingDoctor = { id: string; name: string; subtitle: string | null };

export type UpcomingDay = {
  istDate: string;
  kind: "WORKDAY" | "OFF_DUTY";
  /** Planned doctors for the day (workdays only). */
  doctors: UpcomingDoctor[];
  /** Planned chemists for the day (workdays only): shown as a count, never listed. */
  chemistCount: number;
};

export function getUpcomingRange(todayIst: string): { from: string; to: string } {
  return { from: addIstDays(todayIst, 1), to: addIstDays(todayIst, UPCOMING_DAYS) };
}

/**
 * Read-only week-ahead view built from the ASM's published plans. Days after today only; drafts never appear;
 * ASM-planned stops only (MR ad-hoc deviations are not part of the published plan). Sorted by date.
 */
export function buildUpcomingSchedule(plans: readonly RoutePlan[], todayIst: string): UpcomingDay[] {
  const { from, to } = getUpcomingRange(todayIst);
  return plans
    .filter((plan) => plan.status === "PUBLISHED" && plan.plan_date >= from && plan.plan_date <= to)
    .sort((a, b) => a.plan_date.localeCompare(b.plan_date))
    .map((plan): UpcomingDay => {
      if (plan.day_type !== "WORKDAY") return { istDate: plan.plan_date, kind: "OFF_DUTY", doctors: [], chemistCount: 0 };
      const targets = [...plan.stops].sort((a, b) => a.sequence - b.sequence).filter((s) => s.origin !== "MR_AD_HOC").flatMap((s) => s.targets);
      const doctors = targets
        .filter((t) => t.target_type === "DOCTOR")
        .map((t) => ({ id: t.id, name: t.name ?? "Unnamed doctor", subtitle: t.clinic_name ?? t.facility_type ?? null }));
      return { istDate: plan.plan_date, kind: "WORKDAY", doctors, chemistCount: targets.filter((t) => t.target_type === "CHEMIST").length };
    });
}
