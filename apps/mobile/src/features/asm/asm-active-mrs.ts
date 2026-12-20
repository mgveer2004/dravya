import type { AsmHomeSource, MyTerritoriesResponse } from "../../api/read-models";
import { mrAreasFromTerritory } from "./asm-areas";

type SlimRoute = AsmHomeSource["routes_today"][number];

export type RouteTimes = { route_started_at?: string | null; route_ended_at?: string | null };

/** A team row joined with today's published route times (the roster itself carries only `last_active_at`). */
export type ActiveMrSourceRow = AsmHomeSource["team_today"]["mrs"][number] & RouteTimes;

export type ActiveMrCard = {
  mrId: string;
  fullName: string;
  employeeCode: string | null;
  areaLabel: string;
  checkedInLabel: string;
  met: number;
  planned: number;
  routeStartedAt: string;
};

/** `UNKNOWN` only on a snapshot from an earlier day, where today's route state is not known. */
export type InactiveMrStatus = "ENDED" | "NOT_STARTED" | "UNKNOWN";

export type InactiveMrCard = {
  mrId: string;
  fullName: string;
  employeeCode: string | null;
  areaLabel: string;
  status: InactiveMrStatus;
  statusLabel: string;
  effectiveLastActiveAt: string | null;
  lastActiveLabel: string;
  met: number;
  planned: number;
};

export type ActiveMrsGroups = { active: ActiveMrCard[]; inactive: InactiveMrCard[] };

const MINUTE_MS = 60_000;
export const INACTIVE_STATUS_LABEL: Record<InactiveMrStatus, string> = { ENDED: "Route ended", NOT_STARTED: "Not started", UNKNOWN: "Status unknown" };

const parseMs = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

/** On a route right now: started and not yet ended. A finished route is not "active". */
export const isMrOnRouteNow = (row: RouteTimes): boolean => Boolean(row.route_started_at) && !row.route_ended_at;

export const hasMrEndedRouteToday = (row: RouteTimes): boolean => Boolean(row.route_started_at && row.route_ended_at);

/** First published plan per MR wins (there is one plan per MR per day); the same pick the Home KPI and team rows use. */
export function publishedRouteByMr(routes: readonly SlimRoute[]): Map<string, SlimRoute> {
  const byMr = new Map<string, SlimRoute>();
  for (const route of routes) {
    if (route.published && !byMr.has(route.mr_id)) byMr.set(route.mr_id, route);
  }
  return byMr;
}

/** The cached roster with each MR's published route start / end times (null when the MR has no published route). */
export function withRouteTimes(source: Pick<AsmHomeSource, "team_today" | "routes_today">): ActiveMrSourceRow[] {
  const routes = publishedRouteByMr(source.routes_today);
  return source.team_today.mrs.map((mr) => {
    const route = routes.get(mr.mr_id);
    return { ...mr, route_started_at: route?.route_started_at ?? null, route_ended_at: route?.route_ended_at ?? null };
  });
}

/** Whole minutes elapsed, never negative (a device clock slightly behind the server reads as "just now"). */
const minutesSince = (thenMs: number, nowMs: number): number => Math.max(0, Math.floor((nowMs - thenMs) / MINUTE_MS));

export function formatCheckedInAgo(routeStartedAt: string | null | undefined, nowMs: number = Date.now()): string {
  const startedMs = parseMs(routeStartedAt);
  if (startedMs === null) return "On route";
  const mins = minutesSince(startedMs, nowMs);
  if (mins < 1) return "Checked in just now";
  if (mins === 1) return "Checked in 1 min ago";
  if (mins < 60) return `Checked in ${mins} mins ago`;
  const hrs = Math.floor(mins / 60);
  return hrs === 1 ? "Checked in 1 hr ago" : `Checked in ${hrs} hrs ago`;
}

/** A brand-new MR (no timestamp yet) reads "No activity yet", never NaN or 1970. */
export function formatLastActiveAgo(lastActiveAt: string | null | undefined, nowMs: number = Date.now()): string {
  const activeMs = parseMs(lastActiveAt);
  if (activeMs === null) return "No activity yet";
  const mins = minutesSince(activeMs, nowMs);
  if (mins < 1) return "Active just now";
  if (mins === 1) return "Active 1 min ago";
  if (mins < 60) return `Active ${mins} mins ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs === 1) return "Active 1 hr ago";
  if (hrs < 24) return `Active ${hrs} hrs ago`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? "Active 1 day ago" : `Active ${days} days ago`;
}

/** Readable Area names per MR from the cached ASM territory (no request of its own). */
export function mrAreasMap(territory: MyTerritoriesResponse | null): Map<string, string[]> {
  return new Map(Object.entries(mrAreasFromTerritory(territory)));
}

/** `Jayanagar`, `Jayanagar +2`, `3 areas` (names not cached yet) or `No area assigned`. */
export function formatAreaLabel(names: readonly string[], assignedCount: number): string {
  const [first] = names;
  if (first) return names.length > 1 ? `${first} +${names.length - 1}` : first;
  if (assignedCount > 0) return `${assignedCount} area${assignedCount === 1 ? "" : "s"}`;
  return "No area assigned";
}

/** The latest of the server's last activity and the route start / end, so an older cache without `last_active_at` still reads honestly. */
function latestActivity(row: ActiveMrSourceRow): string | null {
  let best: { value: string; ms: number } | null = null;
  for (const value of [row.last_active_at, row.route_ended_at, row.route_started_at]) {
    const ms = parseMs(value);
    if (value && ms !== null && (best === null || ms > best.ms)) best = { value, ms };
  }
  return best?.value ?? null;
}

const byName = (a: { fullName: string }, b: { fullName: string }) => a.fullName.localeCompare(b.fullName);

/**
 * Active MRs screen groups. Active = on a route right now, latest check-in first. Inactive = everyone else, most recent
 * activity first and never-active MRs last. A snapshot from an earlier day never shows yesterday's open route as live.
 */
export function buildActiveMrsGroups(
  mrs: readonly ActiveMrSourceRow[],
  territory: MyTerritoriesResponse | null,
  { isStaleDay, nowMs = Date.now() }: { isStaleDay: boolean; nowMs?: number },
): ActiveMrsGroups {
  const areas = mrAreasMap(territory);
  const active: { card: ActiveMrCard; ms: number }[] = [];
  const inactive: { card: InactiveMrCard; ms: number }[] = [];

  for (const row of mrs) {
    const base = {
      mrId: row.mr_id,
      fullName: row.full_name,
      employeeCode: row.employee_code,
      areaLabel: formatAreaLabel(areas.get(row.mr_id) ?? [], row.assigned_area_count),
      met: isStaleDay ? 0 : row.completed,
      planned: isStaleDay ? 0 : row.planned,
    };
    if (!isStaleDay && isMrOnRouteNow(row) && row.route_started_at) {
      const card = { ...base, checkedInLabel: formatCheckedInAgo(row.route_started_at, nowMs), routeStartedAt: row.route_started_at };
      active.push({ card, ms: parseMs(row.route_started_at) ?? 0 });
      continue;
    }
    const status: InactiveMrStatus = isStaleDay ? "UNKNOWN" : hasMrEndedRouteToday(row) ? "ENDED" : "NOT_STARTED";
    const effectiveLastActiveAt = latestActivity(row);
    const card = { ...base, status, statusLabel: INACTIVE_STATUS_LABEL[status], effectiveLastActiveAt, lastActiveLabel: formatLastActiveAgo(effectiveLastActiveAt, nowMs) };
    inactive.push({ card, ms: parseMs(effectiveLastActiveAt) ?? Number.NEGATIVE_INFINITY });
  }

  const newestFirst = (a: { card: { fullName: string }; ms: number }, b: { card: { fullName: string }; ms: number }) =>
    (a.ms === b.ms ? 0 : b.ms > a.ms ? 1 : -1) || byName(a.card, b.card);
  return { active: active.sort(newestFirst).map(({ card }) => card), inactive: inactive.sort(newestFirst).map(({ card }) => card) };
}
