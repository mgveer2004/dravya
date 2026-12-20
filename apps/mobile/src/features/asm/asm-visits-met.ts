import type { AsmHomeSource, MyTerritoriesResponse } from "../../api/read-models";
import { visitRate } from "../../home/asm-home-state";
import { formatAreaLabel, hasMrEndedRouteToday, INACTIVE_STATUS_LABEL, isMrOnRouteNow, mrAreasMap, withRouteTimes, type InactiveMrStatus } from "./asm-active-mrs";

export type VisitsMetStatus = "ON_ROUTE" | InactiveMrStatus;
export type VisitsMetFilter = "all" | "with_visits" | "zero_visits";

/** Today's planned route targets met (ad-hoc excluded); every count is null on a snapshot from an earlier day. */
export type VisitsMetSummary = {
  met: number | null;
  planned: number | null;
  pct: number | null;
  /** Null when an older cache predates the split (never a fabricated 0). */
  doctorsMet: number | null;
  chemistsMet: number | null;
};

export type VisitsMetRow = {
  mrId: string;
  fullName: string;
  employeeCode: string | null;
  areaLabel: string;
  status: VisitsMetStatus;
  statusLabel: string;
  met: number | null;
  planned: number | null;
  pct: number | null;
  /** Bar fill, 0..1. */
  progressRatio: number;
  doctorsMet: number | null;
  chemistsMet: number | null;
  hasVisits: boolean;
};

export type VisitsMetViewModel = {
  summary: VisitsMetSummary;
  rows: VisitsMetRow[];
  counts: { all: number; withVisits: number; zeroVisits: number };
};

const STATUS_LABEL: Record<VisitsMetStatus, string> = { ON_ROUTE: "On Route", ...INACTIVE_STATUS_LABEL };

const countOrNull = (value: number | undefined): number | null => (typeof value === "number" ? value : null);

const ratio = (met: number, planned: number): number => (planned > 0 ? Math.min(1, Math.max(0, met / planned)) : 0);

/** Most met first, then most planned, then name, so unplanned MRs settle at the bottom in a stable order. */
const byProgress = (a: VisitsMetRow, b: VisitsMetRow): number =>
  (b.met ?? -1) - (a.met ?? -1) || (b.planned ?? -1) - (a.planned ?? -1) || a.fullName.localeCompare(b.fullName);

/**
 * Visits Met screen: team summary plus one progress row per MR, from the cached ASM Home snapshot and territory (no
 * request of its own). A snapshot from an earlier day blanks every count and route status rather than show yesterday's.
 */
export function buildVisitsMetViewModel(
  source: Pick<AsmHomeSource, "team_today" | "routes_today">,
  territory: MyTerritoriesResponse | null,
  { isStaleDay }: { isStaleDay: boolean },
): VisitsMetViewModel {
  const team = source.team_today;
  const summary: VisitsMetSummary = isStaleDay
    ? { met: null, planned: null, pct: null, doctorsMet: null, chemistsMet: null }
    : {
        met: team.completed,
        planned: team.planned,
        pct: visitRate(team.completed, team.planned),
        doctorsMet: countOrNull(team.doctors_met),
        chemistsMet: countOrNull(team.chemists_met),
      };

  const areas = mrAreasMap(territory);
  const rows = withRouteTimes(source)
    .map((row): VisitsMetRow => {
      const status: VisitsMetStatus = isStaleDay ? "UNKNOWN" : isMrOnRouteNow(row) ? "ON_ROUTE" : hasMrEndedRouteToday(row) ? "ENDED" : "NOT_STARTED";
      return {
        mrId: row.mr_id,
        fullName: row.full_name,
        employeeCode: row.employee_code,
        areaLabel: formatAreaLabel(areas.get(row.mr_id) ?? [], row.assigned_area_count),
        status,
        statusLabel: STATUS_LABEL[status],
        met: isStaleDay ? null : row.completed,
        planned: isStaleDay ? null : row.planned,
        pct: isStaleDay ? null : visitRate(row.completed, row.planned),
        progressRatio: isStaleDay ? 0 : ratio(row.completed, row.planned),
        doctorsMet: isStaleDay ? null : countOrNull(row.doctors_met),
        chemistsMet: isStaleDay ? null : countOrNull(row.chemists_met),
        hasVisits: !isStaleDay && row.completed > 0,
      };
    })
    .sort(byProgress);

  return {
    summary,
    rows,
    counts: {
      all: rows.length,
      withVisits: filterVisitsMetRows(rows, "with_visits").length,
      zeroVisits: filterVisitsMetRows(rows, "zero_visits").length,
    },
  };
}

/** On a stale snapshot every `met` is null, so both narrowed filters are empty and only `all` lists the team. */
export function filterVisitsMetRows(rows: readonly VisitsMetRow[], filter: VisitsMetFilter): VisitsMetRow[] {
  if (filter === "with_visits") return rows.filter((row) => row.met !== null && row.met > 0);
  if (filter === "zero_visits") return rows.filter((row) => row.met === 0);
  return [...rows];
}

/** `Doctors: 5 · Chemists: 3`, or null when either count is unknown (older cache or stale day), never fake zeros. */
export function formatDoctorChemistSplit(doctorsMet: number | null, chemistsMet: number | null): string | null {
  if (doctorsMet === null || chemistsMet === null) return null;
  return `Doctors: ${doctorsMet} · Chemists: ${chemistsMet}`;
}
