import { isPerformanceMonthAllowed, performanceHistoryBounds, type MrPerformanceComparison, type MrPerformanceResponse } from "@dravya/shared";
import { formatDecimal, formatInr, progressPercent } from "./format";

export const NO_TARGET_MESSAGE = "Monthly target not assigned by ASM yet";
export const NO_VISITS_MESSAGE = "No visits logged yet in this period";
export const MONTH_TARGET_TITLE = "Monthly target";
export const TODAY_HERO_TITLE = "Today's Live Hustle";

/** Average of the scored goals. 100+ is achieved, 50+ is on track, anything lower keeps pushing. */
export type TargetPace = "On Track" | "Target Achieved" | "Keep Pushing";

export type GoalLine = { label: string; value: string; percent: number | null };

export type HeroStat = { icon: "pob" | "doctors" | "chemists"; label: string; value: string };

export type PerformanceKpi = {
  key: "coverage" | "days" | "calls" | "samples";
  label: string;
  value: string;
  detail: string | null;
  progress: number | null;
};

export type TerritoryLine = {
  id: string;
  name: string;
  doctorsMet: number;
  chemistsMet: number;
  subtitle: string;
  pobText: string;
  sharePercent: number | null;
};

export type TrendTone = "up" | "down" | "flat" | "none";

export type TrendBadge = { tone: TrendTone; label: string };

export type PerformanceMonthNav = {
  monthYear: string;
  label: string;
  canGoOlder: boolean;
  canGoNewer: boolean;
};

export type PerformanceHero =
  | {
      kind: "month-target";
      monthLabel: string;
      title: string;
      achievementPercent: number | null;
      status: TargetPace | null;
      setByName: string | null;
      goals: GoalLine[];
      trend: TrendBadge;
    }
  | {
      kind: "month-actuals";
      monthLabel: string;
      stats: HeroStat[];
      footnote: string;
      trend: TrendBadge;
    }
  | {
      kind: "today";
      title: string;
      stats: HeroStat[];
      footnote: string | null;
    };

export type PerformanceView = {
  hero: PerformanceHero;
  kpis: PerformanceKpi[];
  territories: TerritoryLine[];
  emptyTerritories: string | null;
};

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function monthLabel(monthYear: string): string {
  const name = MONTH_NAMES[Number(monthYear.slice(5, 7)) - 1];
  return name ? `${name} ${monthYear.slice(0, 4)}` : monthYear;
}

function shortMonthLabel(monthYear: string): string {
  const name = SHORT_MONTHS[Number(monthYear.slice(5, 7)) - 1];
  return name ? `${name} ${monthYear.slice(0, 4)}` : monthYear;
}

/** Last 6 IST months. The newer chevron stops on the current month; the older one stops five months back. */
export function performanceMonthNav(selectedMonth: string, currentMonth: string): PerformanceMonthNav {
  const bounds = performanceHistoryBounds(currentMonth);
  let monthYear = selectedMonth;
  if (!isPerformanceMonthAllowed(monthYear, currentMonth)) {
    monthYear = monthYear > bounds.newest ? bounds.newest : bounds.oldest;
  }
  return {
    monthYear,
    label: monthLabel(monthYear),
    canGoOlder: monthYear > bounds.oldest,
    canGoNewer: monthYear < bounds.newest,
  };
}

/** Motivating pill for This Month. Percent comes from POB, then doctor calls when the previous POB is zero. */
export function formatTrendBadge(comparison: MrPerformanceComparison): TrendBadge {
  const when = shortMonthLabel(comparison.previousMonthYear);
  if (comparison.trend === "NO_BASELINE") return { tone: "none", label: `No baseline in ${when}` };
  if (comparison.trend === "FLAT") return { tone: "flat", label: `Same as ${when}` };
  const percent = comparison.previousPob > 0 ? comparison.pobDeltaPercent : comparison.doctorsDeltaPercent;
  const magnitude = percent === null ? null : Math.abs(percent);
  const arrow = comparison.trend === "UP" ? "↑" : "↓";
  const phrase = comparison.trend === "UP" ? "Better than last month" : "Lower than last month";
  const head = magnitude === null ? arrow : `${arrow} ${magnitude}%`;
  return {
    tone: comparison.trend === "UP" ? "up" : "down",
    label: `${head} vs ${when} · ${phrase}`,
  };
}

export function paceFromPercent(percent: number): TargetPace {
  if (percent >= 100) return "Target Achieved";
  if (percent >= 50) return "On Track";
  return "Keep Pushing";
}

function averagePercent(values: readonly (number | null)[]): number | null {
  const scored = values.filter((value): value is number => value !== null);
  if (scored.length === 0) return null;
  return Math.round(scored.reduce((sum, value) => sum + value, 0) / scored.length);
}

type Target = NonNullable<MrPerformanceResponse["target"]>;
type TargetGoal = { pick: (target: Target) => number; line: (response: MrPerformanceResponse, target: Target) => GoalLine; strip: (target: Target) => string };

const TARGET_GOALS: readonly TargetGoal[] = [
  {
    pick: (target) => target.pobTarget,
    line: ({ metrics }, target) => ({
      label: "POB Target",
      value: `${formatInr(metrics.totalPob)} / ${formatInr(target.pobTarget)}`,
      percent: progressPercent(metrics.totalPob, target.pobTarget),
    }),
    strip: (target) => formatInr(target.pobTarget),
  },
  {
    pick: (target) => target.doctorCallTarget,
    line: ({ metrics }, target) => ({
      label: "Doctor Calls",
      value: `${metrics.doctorsMet} / ${target.doctorCallTarget}`,
      percent: progressPercent(metrics.doctorsMet, target.doctorCallTarget),
    }),
    strip: (target) => `${target.doctorCallTarget} doctor calls`,
  },
  {
    pick: (target) => target.chemistCallTarget,
    line: ({ metrics }, target) => ({
      label: "Chemist Calls",
      value: `${metrics.chemistsMet} / ${target.chemistCallTarget}`,
      percent: progressPercent(metrics.chemistsMet, target.chemistCallTarget),
    }),
    strip: (target) => `${target.chemistCallTarget} chemist calls`,
  },
];

/**
 * Only the goals the ASM actually set (> 0), so a POB-only target never shows `0 doctor calls`. An all-zero target
 * keeps all three lines (each without a percent) so the scorecard never renders an empty goal list.
 */
function activeGoals(target: Target): readonly TargetGoal[] {
  const active = TARGET_GOALS.filter((goal) => goal.pick(target) > 0);
  return active.length > 0 ? active : TARGET_GOALS;
}

function monthTargetGoals(response: MrPerformanceResponse): GoalLine[] {
  const { target } = response;
  if (!target) return [];
  return activeGoals(target).map((goal) => goal.line(response, target));
}

function monthlyTargetStrip(response: MrPerformanceResponse): string | null {
  const { target } = response;
  if (!target) return null;
  return [`${monthLabel(response.monthYear)} target`, ...activeGoals(target).map((goal) => goal.strip(target))].join(" · ");
}

function kpisOf(metrics: MrPerformanceResponse["metrics"]): PerformanceKpi[] {
  const corePercent = progressPercent(metrics.coreDoctorsMet, metrics.coreDoctorsTotal > 0 ? metrics.coreDoctorsTotal : null);
  return [
    {
      key: "coverage",
      label: "Core Coverage",
      value: `${metrics.coreDoctorsMet} / ${metrics.coreDoctorsTotal}`,
      detail: corePercent === null ? null : `${corePercent}%`,
      progress: corePercent,
    },
    { key: "days", label: "Active Field Days", value: String(metrics.activeFieldDays), detail: null, progress: null },
    { key: "calls", label: "Avg Doctor Calls / Day", value: formatDecimal(metrics.avgDoctorCallsPerDay), detail: null, progress: null },
    { key: "samples", label: "Samples Distributed", value: String(metrics.samplesDistributed), detail: null, progress: null },
  ];
}

function territoriesOf(response: MrPerformanceResponse): TerritoryLine[] {
  const total = response.territoryBreakdown.reduce((sum, row) => sum + row.totalPob, 0);
  return response.territoryBreakdown.map((row) => ({
    id: row.territoryId,
    name: row.territoryName,
    doctorsMet: row.doctorsMet,
    chemistsMet: row.chemistsMet,
    subtitle: `Doctors met ${row.doctorsMet} · Chemists met ${row.chemistsMet}`,
    pobText: formatInr(row.totalPob),
    sharePercent: total > 0 ? Math.round((row.totalPob / total) * 100) : null,
  }));
}

/**
 * Month with an ASM target is a progress scorecard. Month without one is month-to-date actuals.
 * Today is today's hustle, with the monthly target as a single strip when one exists.
 */
export function buildPerformanceView(response: MrPerformanceResponse): PerformanceView {
  const { metrics, target } = response;
  const kpis = kpisOf(metrics);
  const territories = territoriesOf(response);
  const emptyTerritories = response.territoryBreakdown.length === 0 ? NO_VISITS_MESSAGE : null;
  const label = monthLabel(response.monthYear);

  if (response.period === "today") {
    return {
      hero: {
        kind: "today",
        title: TODAY_HERO_TITLE,
        stats: [
          { icon: "pob", label: "Today's POB", value: formatInr(metrics.totalPob) },
          { icon: "doctors", label: "Doctors Met Today", value: String(metrics.doctorsMet) },
          { icon: "chemists", label: "Chemists Met Today", value: String(metrics.chemistsMet) },
        ],
        footnote: monthlyTargetStrip(response),
      },
      kpis,
      territories,
      emptyTerritories,
    };
  }

  const trend = formatTrendBadge(response.comparison);
  if (target) {
    const goals = monthTargetGoals(response);
    const achievementPercent = averagePercent(goals.map((goal) => goal.percent));
    return {
      hero: {
        kind: "month-target",
        monthLabel: label,
        title: MONTH_TARGET_TITLE,
        achievementPercent,
        status: achievementPercent === null ? null : paceFromPercent(achievementPercent),
        setByName: target.setByName,
        goals,
        trend,
      },
      kpis,
      territories,
      emptyTerritories,
    };
  }

  return {
    hero: {
      kind: "month-actuals",
      monthLabel: label,
      stats: [
        { icon: "pob", label: "Month-to-Date POB", value: formatInr(metrics.totalPob) },
        { icon: "doctors", label: "Doctors Met", value: String(metrics.doctorsMet) },
        { icon: "chemists", label: "Chemists Met", value: String(metrics.chemistsMet) },
      ],
      footnote: NO_TARGET_MESSAGE,
      trend,
    },
    kpis,
    territories,
    emptyTerritories,
  };
}
