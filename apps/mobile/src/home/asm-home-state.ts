import type { TargetType } from "@dravya/shared";
import type { AsmHomeSource } from "../api/read-models";
import { getCurrentIstDateString } from "../utils/ist-date";
import { computeMetRate } from "./kpi";

/** The joint-visit bell is live for 30 minutes from `window_started_at`. */
export const JOINT_VISIT_WINDOW_MINUTES = 30;

export type BellCardView = {
  id: string;
  mrName: string;
  targetName: string;
  targetType: TargetType;
  microAreaName: string | null;
  /** Whole minutes left, rounded up so the last partial minute still reads "1m left"; 0..30. */
  minutesLeft: number;
  expiresAt: string;
};

export type TeamRouteStatus = "PLANNED" | "ON_ROUTE" | "COMPLETED" | "NO_ROUTE" | "OFF_DAY" | "UNKNOWN";

export type TeamMrRow = {
  mrId: string;
  name: string;
  employeeCode: string | null;
  areaNames: string[];
  assignedAreaCount: number;
  /** 0 assigned Areas. */
  benched: boolean;
  status: TeamRouteStatus;
  stopsCompleted: number;
  stopsTotal: number;
};

export type AsmHomeView = {
  bellCards: BellCardView[];
  approvals: {
    /** MR ad-hoc stops awaiting this ASM's decision today; null when the snapshot is from an older day. */
    adHocCount: number | null;
    /** Pending New Doctor + New Chemist submissions. */
    newEntityCount: number;
    /** True when the queue page was full, so the real count may be higher ("100+"). */
    newEntityCountCapped: boolean;
  };
  kpi: {
    teamVisitsToday: { done: number; planned: number } | null;
    mtdTeamVisits: number | null;
    teamMetRate: number | null;
  };
  /** Null when the snapshot is from an older day. `unscheduled` MRs are highlighted in amber. */
  coverage: { planned: number; total: number; unscheduled: number } | null;
  team: TeamMrRow[];
  teamTruncated: boolean;
  /** True when "today" figures come from a previous IST day (offline cold start the next morning). */
  stale: boolean;
};

const STATUS_RANK: Record<TeamRouteStatus, number> = {
  NO_ROUTE: 0,
  ON_ROUTE: 1,
  PLANNED: 2,
  UNKNOWN: 3,
  OFF_DAY: 4,
  COMPLETED: 5,
};

/** Live (PENDING, unexpired) joint-visit cards, soonest-expiring first. Expiry is evaluated at render time. */
export function resolveBellCards(cards: AsmHomeSource["bell_cards"], now: Date): BellCardView[] {
  const nowMs = now.getTime();
  return cards
    .filter((card) => card.status === "PENDING")
    .map((card) => ({ card, expiresMs: Date.parse(card.window_expires_at) }))
    .filter(({ expiresMs }) => Number.isFinite(expiresMs) && expiresMs > nowMs)
    .sort((a, b) => a.expiresMs - b.expiresMs)
    .map(({ card, expiresMs }) => ({
      id: card.id,
      mrName: card.mr_name,
      targetName: card.target_name,
      targetType: card.target_type,
      microAreaName: card.micro_area_name,
      minutesLeft: Math.min(JOINT_VISIT_WINDOW_MINUTES, Math.max(0, Math.ceil((expiresMs - nowMs) / 60_000))),
      expiresAt: card.window_expires_at,
    }));
}

/**
 * Everything the ASM Home renders, from the stored source. Pure: the same code serves the live response and the
 * encrypted offline snapshot, so the two can never drift. There is deliberately no "my own route" anywhere in here:
 * ASMs manage MR routes and joint visits, they do not run solo routes.
 */
export function buildAsmHome(source: AsmHomeSource, now: Date = new Date()): AsmHomeView {
  const today = getCurrentIstDateString(now);
  const sameDay = source.ist_date === today;
  const sameMonth = source.ist_date.slice(0, 7) === today.slice(0, 7);

  // First published plan per MR wins (there is one plan per MR per day).
  const routeByMr = new Map<string, AsmHomeSource["routes_today"][number]>();
  for (const route of source.routes_today) {
    if (route.published && !routeByMr.has(route.mr_id)) routeByMr.set(route.mr_id, route);
  }

  const team: TeamMrRow[] = source.team_today.mrs
    .map((mr): TeamMrRow => {
      const route = sameDay ? routeByMr.get(mr.mr_id) : undefined;
      let status: TeamRouteStatus = "UNKNOWN";
      if (sameDay) {
        if (!route) status = "NO_ROUTE";
        else if (route.day_type !== "WORKDAY") status = "OFF_DAY";
        else if (route.route_ended_at) status = "COMPLETED";
        else if (route.route_started_at) status = "ON_ROUTE";
        else status = "PLANNED";
      }
      return {
        mrId: mr.mr_id,
        name: mr.full_name,
        employeeCode: mr.employee_code,
        areaNames: source.mr_areas[mr.mr_id] ?? [],
        assignedAreaCount: mr.assigned_area_count,
        benched: mr.assigned_area_count === 0,
        status,
        stopsCompleted: route?.stop_completed ?? 0,
        stopsTotal: route?.stop_total ?? 0,
      };
    })
    .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.name.localeCompare(b.name));

  const total = Math.max(source.team_today.mr_count, source.team_today.mrs.length);
  const planned = team.filter((row) => row.status !== "NO_ROUTE" && row.status !== "UNKNOWN").length;

  return {
    bellCards: resolveBellCards(source.bell_cards, now),
    approvals: {
      adHocCount: sameDay ? source.team_today.ad_hoc_pending : null,
      newEntityCount: source.entity_approvals.pending,
      newEntityCountCapped: source.entity_approvals.has_more,
    },
    kpi: {
      teamVisitsToday: sameDay ? { done: source.team_today.completed, planned: source.team_today.planned } : null,
      mtdTeamVisits: sameMonth ? source.team_mtd.completed : null,
      teamMetRate: sameMonth ? computeMetRate(source.team_mtd.completed, source.team_mtd.did_not_meet) : null,
    },
    coverage: sameDay ? { planned, total, unscheduled: Math.max(0, total - planned) } : null,
    team,
    teamTruncated: source.team_today.mrs_truncated || source.routes_truncated,
    stale: !sameDay,
  };
}
