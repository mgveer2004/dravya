import type { AsmHomeSource, MyTerritoriesResponse } from "../../api/read-models";
import { formatAreaLabel, hasMrEndedRouteToday, INACTIVE_STATUS_LABEL, isMrOnRouteNow, mrAreasMap, withRouteTimes, type InactiveMrStatus } from "./asm-active-mrs";

export type TodaysPobStatus = "ON_ROUTE" | InactiveMrStatus;
export type TodaysPobFilter = "all" | "with_pob" | "no_pob";

/** Team POB from today's valid met visits; rupees and orders are null on a stale day or an older cache without POB (never a fabricated 0). */
export type TodaysPobSummary = {
  totalInr: number | null;
  ordersCount: number | null;
  mrsWithPob: number;
  totalMrs: number;
};

export type TodaysPobRow = {
  mrId: string;
  fullName: string;
  employeeCode: string | null;
  areaLabel: string;
  status: TodaysPobStatus;
  statusLabel: string;
  pobTotalInr: number | null;
  pobOrdersCount: number | null;
  /** Whole percent of the team's rupees, 1..100; null when either side is unknown or 0. */
  sharePct: number | null;
  hasPob: boolean;
};

export type TodaysPobViewModel = {
  summary: TodaysPobSummary;
  rows: TodaysPobRow[];
  counts: { all: number; withPob: number; noPob: number };
  /** False on a stale day or an older cache without per-MR POB: only the full list is meaningful then. */
  hasPobData: boolean;
};

const STATUS_LABEL: Record<TodaysPobStatus, string> = { ON_ROUTE: "On Route", ...INACTIVE_STATUS_LABEL };

const amountOrNull = (value: number | undefined): number | null => (typeof value === "number" ? value : null);

/** Most rupees first, then most orders, then name; unknown POB settles at the bottom. */
const byPob = (a: TodaysPobRow, b: TodaysPobRow): number =>
  (b.pobTotalInr ?? -1) - (a.pobTotalInr ?? -1) || (b.pobOrdersCount ?? -1) - (a.pobOrdersCount ?? -1) || a.fullName.localeCompare(b.fullName);

/**
 * Today's POB screen: team total plus one row per MR, from the cached ASM Home snapshot and territory (no request of
 * its own). A snapshot from an earlier day blanks every amount and route status rather than show yesterday's orders.
 */
export function buildTodaysPobViewModel(
  source: Pick<AsmHomeSource, "team_today" | "routes_today">,
  territory: MyTerritoriesResponse | null,
  { isStaleDay }: { isStaleDay: boolean },
): TodaysPobViewModel {
  const team = source.team_today;
  const totalInr = isStaleDay ? null : amountOrNull(team.pob_total_inr);
  const ordersCount = isStaleDay ? null : amountOrNull(team.pob_orders_count);

  const areas = mrAreasMap(territory);
  const rows = withRouteTimes(source)
    .map((row): TodaysPobRow => {
      const status: TodaysPobStatus = isStaleDay ? "UNKNOWN" : isMrOnRouteNow(row) ? "ON_ROUTE" : hasMrEndedRouteToday(row) ? "ENDED" : "NOT_STARTED";
      const pobTotalInr = isStaleDay ? null : amountOrNull(row.pob_total_inr);
      const pobOrdersCount = isStaleDay ? null : amountOrNull(row.pob_orders_count);
      const hasPob = pobTotalInr !== null && pobTotalInr > 0;
      return {
        mrId: row.mr_id,
        fullName: row.full_name,
        employeeCode: row.employee_code,
        areaLabel: formatAreaLabel(areas.get(row.mr_id) ?? [], row.assigned_area_count),
        status,
        statusLabel: STATUS_LABEL[status],
        pobTotalInr,
        pobOrdersCount,
        sharePct: hasPob && totalInr !== null && totalInr > 0 ? Math.min(100, Math.round((pobTotalInr / totalInr) * 100)) : null,
        hasPob,
      };
    })
    .sort(byPob);

  return {
    summary: { totalInr, ordersCount, mrsWithPob: rows.filter((row) => row.hasPob).length, totalMrs: rows.length },
    rows,
    counts: {
      all: rows.length,
      withPob: filterTodaysPobRows(rows, "with_pob").length,
      noPob: filterTodaysPobRows(rows, "no_pob").length,
    },
    hasPobData: rows.some((row) => row.pobTotalInr !== null),
  };
}

/** With POB and No POB partition the team whenever per-MR POB is known; unknown rows only appear under All. */
export function filterTodaysPobRows(rows: readonly TodaysPobRow[], filter: TodaysPobFilter): TodaysPobRow[] {
  if (filter === "with_pob") return rows.filter((row) => row.pobTotalInr !== null && row.pobTotalInr > 0);
  if (filter === "no_pob") return rows.filter((row) => row.pobTotalInr === 0);
  return [...rows];
}

/** `No orders yet`, `1 order`, `3 orders`; null when the count is unknown. */
export function formatOrdersCount(ordersCount: number | null): string | null {
  if (ordersCount === null) return null;
  if (ordersCount === 0) return "No orders yet";
  return ordersCount === 1 ? "1 order" : `${ordersCount} orders`;
}

/** One-line Today's POB tile caption on ASM Home. */
export function todaysPobCaption({ totalInr, ordersCount, isStaleDay }: { totalInr: number | null; ordersCount: number | null; isStaleDay: boolean }): string {
  if (isStaleDay) return "from valid visits today";
  if (totalInr === null) return "Pull down to refresh";
  if (ordersCount === 0 || totalInr === 0) return "No orders yet";
  if (ordersCount === null) return "from valid visits today";
  return ordersCount === 1 ? "1 order today" : `${ordersCount} orders today`;
}

/** Team card metadata: `3 orders · 1 of 2 MRs booked`, `No orders booked yet today`, or a refresh hint / em dash when unknown. */
export function todaysPobSummaryLine(summary: TodaysPobSummary, isStaleDay: boolean): string {
  if (isStaleDay) return "—";
  if (summary.totalInr === null) return "Pull down to refresh POB";
  if (summary.totalInr === 0) return "No orders booked yet today";
  const booked = `${summary.mrsWithPob} of ${summary.totalMrs} MR${summary.totalMrs === 1 ? "" : "s"} booked`;
  const orders = formatOrdersCount(summary.ordersCount);
  return orders ? `${orders} · ${booked}` : booked;
}
