import type { AsmHomeSource, MyTerritoriesResponse } from "../../api/read-models";
import { formatInr } from "../performance/format";
import { formatZoneCode } from "./asm-areas";

type TeamTodayRow = AsmHomeSource["team_today"]["mrs"][number];

/** One assigned Area: its code (the name when the code is blank) and its readable name (the code when the name is blank). */
export type MrAreaCode = { code: string; name: string };

/**
 * The cached snapshot carries per-MR numbers for today only (`team_mtd` is a team total), so every stat is a Today
 * stat. Null means unknown (stale day, older cache, or an MR missing from the team rows), never a fabricated 0.
 */
export type TeamRosterStats = {
  periodLabel: "Today";
  visitsMet: number | null;
  visitsPlanned: number | null;
  pobTotalInr: number | null;
  pobOrdersCount: number | null;
};

export type TeamRosterRow = {
  mrId: string;
  fullName: string;
  initials: string;
  employeeCode: string | null;
  areas: MrAreaCode[];
  /** `BLR-JAY-01`, `BLR-JAY-01 +2`, `2 areas` (territory not cached yet) or `Unassigned`. */
  areaCodeLabel: string;
  /** Every assigned Area code and name, for search. */
  searchableAreas: string[];
  stats: TeamRosterStats;
};

export type TeamRoster = {
  /** `BLR-ZONE-1`, `2 zones`, or null until the territory is known. */
  zoneLabel: string | null;
  mrCount: number;
  rows: TeamRosterRow[];
};

const byCode = (a: MrAreaCode, b: MrAreaCode): number => a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: "base" });

/** Assigned Areas per MR id from the cached ASM territory, sorted by code and deduplicated. Vacant Areas are skipped. */
export function mrAreaCodesMap(territory: MyTerritoriesResponse | null): Map<string, MrAreaCode[]> {
  const byMr = new Map<string, Map<string, MrAreaCode>>();
  if (territory?.role !== "ASM") return new Map();
  for (const zone of territory.zones) {
    for (const area of zone.areas) {
      if (!area.mr) continue;
      const code = area.code.trim() || area.name.trim();
      if (!code) continue;
      const areas = byMr.get(area.mr.id) ?? new Map<string, MrAreaCode>();
      if (!areas.has(code)) areas.set(code, { code, name: area.name.trim() || code });
      byMr.set(area.mr.id, areas);
    }
  }
  return new Map([...byMr].map(([mrId, areas]) => [mrId, [...areas.values()].sort(byCode)]));
}

/** `BLR-JAY-01`, `BLR-JAY-01 +2`, `2 areas` (assigned but the territory is not cached yet) or `Unassigned`. */
export function formatAreaCodeLabel(areas: readonly MrAreaCode[], assignedCount = 0): string {
  const [first] = areas;
  if (first) return areas.length > 1 ? `${first.code} +${areas.length - 1}` : first.code;
  if (assignedCount > 0) return `${assignedCount} area${assignedCount === 1 ? "" : "s"}`;
  return "Unassigned";
}

/** First letter of the first and last words, uppercased: `Asha Rao` is `AR`, `Asha` is `A`, a blank name is `?`. */
export function initialsOf(fullName: string): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (!first) return "?";
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  return `${Array.from(first)[0] ?? ""}${last ? (Array.from(last)[0] ?? "") : ""}`.toUpperCase();
}

const UNKNOWN_STATS: TeamRosterStats = { periodLabel: "Today", visitsMet: null, visitsPlanned: null, pobTotalInr: null, pobOrdersCount: null };

function todayStats(row: TeamTodayRow | undefined, isStaleDay: boolean): TeamRosterStats {
  if (!row || isStaleDay) return UNKNOWN_STATS;
  return {
    periodLabel: "Today",
    visitsMet: row.completed,
    visitsPlanned: row.planned,
    pobTotalInr: row.pob_total_inr ?? null,
    pobOrdersCount: row.pob_orders_count ?? null,
  };
}

function zoneLabelOf(territory: MyTerritoriesResponse | null): string | null {
  if (territory?.role !== "ASM") return null;
  const [first] = territory.zones;
  if (!first) return null;
  return territory.zones.length === 1 ? formatZoneCode(first) : `${territory.zones.length} zones`;
}

/** Codes nulls-last, so the tie-break never depends on input order. */
const compareNullable = (a: string | null, b: string | null): number => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b));

const byRosterOrder = (a: TeamRosterRow, b: TeamRosterRow): number =>
  a.fullName.localeCompare(b.fullName, undefined, { sensitivity: "base" }) || compareNullable(a.employeeCode, b.employeeCode) || a.mrId.localeCompare(b.mrId);

/**
 * My Team roster from the cached ASM Home snapshot and territory (no request of its own): every MR in today's team rows
 * plus any MR assigned an Area in the territory but missing from those rows, A to Z. A snapshot from an earlier day
 * blanks today's numbers rather than show yesterday's.
 */
export function buildTeamRoster(
  source: Pick<AsmHomeSource, "team_today"> | null,
  territory: MyTerritoriesResponse | null,
  { isStaleDay }: { isStaleDay: boolean },
): TeamRoster {
  const areasByMr = mrAreaCodesMap(territory);
  const teamRows = new Map((source?.team_today.mrs ?? []).map((row) => [row.mr_id, row]));
  const territoryMrs = new Map<string, { full_name: string; employee_code: string | null }>();
  if (territory?.role === "ASM") {
    for (const area of territory.zones.flatMap((zone) => zone.areas)) {
      if (area.mr && !territoryMrs.has(area.mr.id)) territoryMrs.set(area.mr.id, area.mr);
    }
  }

  const mrIds = new Set([...teamRows.keys(), ...territoryMrs.keys()]);
  const rows = [...mrIds].map((mrId): TeamRosterRow => {
    const team = teamRows.get(mrId);
    const assigned = territoryMrs.get(mrId);
    const fullName = (team?.full_name ?? assigned?.full_name ?? "").trim();
    const areas = areasByMr.get(mrId) ?? [];
    return {
      mrId,
      fullName,
      initials: initialsOf(fullName),
      employeeCode: team?.employee_code ?? assigned?.employee_code ?? null,
      areas,
      areaCodeLabel: formatAreaCodeLabel(areas, team?.assigned_area_count ?? 0),
      searchableAreas: [...new Set(areas.flatMap((area) => [area.code, area.name]))],
      stats: todayStats(team, isStaleDay),
    };
  });

  return { zoneLabel: zoneLabelOf(territory), mrCount: rows.length, rows: rows.sort(byRosterOrder) };
}

/** Case-insensitive match on name, employee code, or any assigned Area code or name; a blank query keeps every row. */
export function filterTeamRoster(rows: readonly TeamRosterRow[], query: string): TeamRosterRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter((row) => [row.fullName, row.employeeCode ?? "", ...row.searchableAreas].some((value) => value.toLowerCase().includes(needle)));
}

/** `BLR-ZONE-1 · 12 MRs`, `DEV-ZONE · 1 MR`, or just the count until the territory is known. */
export function teamRosterSubtitle({ zoneLabel, mrCount }: Pick<TeamRoster, "zoneLabel" | "mrCount">): string {
  const count = `${mrCount} MR${mrCount === 1 ? "" : "s"}`;
  return zoneLabel ? `${zoneLabel} · ${count}` : count;
}

/** `Today: 3 / 7 visits · ₹1,200 POB`, `Today: No visits planned · ₹0 POB`, or `Today: —` when nothing is known. */
export function formatRosterStats(stats: TeamRosterStats): string {
  const { periodLabel, visitsMet, visitsPlanned, pobTotalInr } = stats;
  if (visitsPlanned === null && pobTotalInr === null) return `${periodLabel}: —`;
  const visits = visitsPlanned === null || visitsMet === null ? "— visits" : visitsPlanned === 0 ? "No visits planned" : `${visitsMet} / ${visitsPlanned} visits`;
  const pob = pobTotalInr === null ? "— POB" : `${formatInr(pobTotalInr)} POB`;
  return `${periodLabel}: ${visits} · ${pob}`;
}
