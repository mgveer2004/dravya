import type { TargetType } from "@dravya/shared";
import type { AsmHomeSource, SlimFieldAlert, SlimPlannerEvent } from "../api/read-models";
import { hasMrEndedRouteToday, isMrOnRouteNow, publishedRouteByMr } from "../features/asm/asm-active-mrs";
import { todaysPobCaption } from "../features/asm/asm-todays-pob";
import { formatInr } from "../features/performance/format";
import { getCurrentIstDateString } from "../utils/ist-date";

/** The joint-visit bell is live for 30 minutes from `window_started_at`. */
export const JOINT_VISIT_WINDOW_MINUTES = 30;

export type BellCardView = {
  id: string;
  mrName: string;
  targetName: string;
  targetType: TargetType;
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
  /** Today's planned route targets met / planned: the same unit (and source) as the Visits Met tile. */
  met: number;
  planned: number;
  didNotMeet: number;
  diverted: number;
  /** Today's POB from valid met visits; null on an older day or a cache that predates per-MR POB (never a fake ₹0). */
  pobTotalInr: number | null;
  pobOrdersCount: number | null;
};

export type VisitTally = {
  met: number;
  planned: number;
  /** Whole percent of planned targets met; null when nothing was planned (never 100% on an empty day). */
  rate: number | null;
};

export type AsmHomeView = {
  bellCards: BellCardView[];
  approvals: {
    /** MR ad-hoc stops awaiting this ASM's decision today; null when the snapshot is from an older day. */
    adHoc: number | null;
    /** Pending New Doctor + New Chemist profiles. */
    profiles: number;
    /** Pending Doctor <-> Chemist link requests. */
    links: number;
    total: number;
    /** True when a queue page was full, so the real count may be higher ("100+"). */
    capped: boolean;
  };
  kpi: {
    /** MRs on a route right now (started, not ended) / team size, plus today's ended routes. Null when the snapshot is from an older day. */
    activeMrs: { onRoute: number; ended: number; total: number; caption: string } | null;
    /** `doctorsMet + chemistsMet === met`; each is null when an older cache predates the split. */
    visitsToday: (VisitTally & { doctorsMet: number | null; chemistsMet: number | null }) | null;
    /** Ended routes vs started-or-planned workday routes still open. */
    eod: { submitted: number; pending: number } | null;
    /** Today's team POB tile. Rupees / orders are null on an older day or a cache without POB; `value` is then an em dash. */
    pobToday: { totalInr: number | null; ordersCount: number | null; value: string; caption: string };
    /** Month to date; null when the snapshot is from an older month. */
    mtd: (VisitTally & { didNotMeet: number; pobTotalInr: number | null; pobOrdersCount: number | null }) | null;
  };
  team: TeamMrRow[];
  teamTruncated: boolean;
  /** True when "today" figures come from a previous IST day (offline cold start the next morning). */
  stale: boolean;
  /** Null when the read failed or the snapshot is from an older day (rendered as unavailable, never as "no alerts"). */
  fieldAlerts: SlimFieldAlert[] | null;
  upcoming: SlimPlannerEvent[] | null;
  upcomingHasMore: boolean;
};

const STATUS_RANK: Record<TeamRouteStatus, number> = {
  NO_ROUTE: 0,
  ON_ROUTE: 1,
  PLANNED: 2,
  UNKNOWN: 3,
  OFF_DAY: 4,
  COMPLETED: 5,
};

/** Met / planned as a whole percent, clamped to 0..100. Nothing planned is null (an em dash), never 100%. */
export function visitRate(met: number, planned: number): number | null {
  if (planned <= 0) return null;
  return Math.round((Math.max(0, Math.min(met, planned)) / planned) * 100);
}

const tally = (met: number, planned: number): VisitTally => ({ met, planned, rate: visitRate(met, planned) });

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
      minutesLeft: Math.min(JOINT_VISIT_WINDOW_MINUTES, Math.max(0, Math.ceil((expiresMs - nowMs) / 60_000))),
      expiresAt: card.window_expires_at,
    }));
}

/** One-line Active MRs tile caption. */
export function activeMrsCaption(onRoute: number, ended: number, total: number): string {
  if (onRoute > 0) return ended > 0 ? `${onRoute} on field · ${ended} done` : "On field right now";
  if (ended > 0) return `${ended} finished today`;
  return total > 0 ? "Not started yet" : "No MRs assigned";
}

/** One-line Visits Met tile caption: the doctor / chemist split once anything is met, else the planned-target rate. */
export function visitsMetCaption(visits: AsmHomeView["kpi"]["visitsToday"]): string {
  if (!visits) return "planned targets today";
  if (visits.met > 0 && visits.doctorsMet !== null && visits.chemistsMet !== null) return `${visits.doctorsMet} Dr · ${visits.chemistsMet} Ch met`;
  return visits.rate === null ? "no targets planned" : `${visits.rate}% of planned targets`;
}

/** Today's EOD split: an ended route is submitted; a planned or running workday route is pending; the rest owe none. */
export function splitEod(team: readonly TeamMrRow[]): { submitted: TeamMrRow[]; pending: TeamMrRow[]; noEod: TeamMrRow[] } {
  return {
    submitted: team.filter((row) => row.status === "COMPLETED"),
    pending: team.filter((row) => row.status === "ON_ROUTE" || row.status === "PLANNED"),
    noEod: team.filter((row) => row.status === "NO_ROUTE" || row.status === "OFF_DAY" || row.status === "UNKNOWN"),
  };
}

export type TeamMetric = "VISITS" | "POB";

export type RankedTeamRow = TeamMrRow & {
  /** Targets met (VISITS) or today's POB in rupees (POB); null when the POB is not known. */
  value: number | null;
  /** Bar fill 0..1: met / planned for VISITS, share of the team's top POB for POB. */
  progress: number;
};

/** My Team Today ranking: highest first, then most orders (POB), then name. Unknown POB sorts last. */
export function rankTeam(team: readonly TeamMrRow[], metric: TeamMetric): RankedTeamRow[] {
  if (metric === "VISITS") {
    return team
      .map((row) => ({ ...row, value: row.met, progress: row.planned > 0 ? Math.min(1, row.met / row.planned) : 0 }))
      .sort((a, b) => b.met - a.met || b.planned - a.planned || a.name.localeCompare(b.name));
  }
  const top = Math.max(0, ...team.map((row) => row.pobTotalInr ?? 0));
  return team
    .map((row) => ({ ...row, value: row.pobTotalInr, progress: row.pobTotalInr !== null && top > 0 ? row.pobTotalInr / top : 0 }))
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || (b.pobOrdersCount ?? -1) - (a.pobOrdersCount ?? -1) || a.name.localeCompare(b.name));
}

/**
 * Everything the ASM Home renders, from the stored source. Pure: the same code serves the live response and the
 * encrypted offline snapshot, so the two can never drift. There is deliberately no "my own route" anywhere in here:
 * ASMs manage MR routes and joint visits, they do not run solo routes. `mrAreas` comes from the shared territory query.
 */
export function buildAsmHome(source: AsmHomeSource, now: Date = new Date(), mrAreas: Readonly<Record<string, string[]>> = {}): AsmHomeView {
  const today = getCurrentIstDateString(now);
  const sameDay = source.ist_date === today;
  const sameMonth = source.ist_date.slice(0, 7) === today.slice(0, 7);

  const routeByMr = publishedRouteByMr(source.routes_today);
  const rosterRoutes = source.team_today.mrs.flatMap((mr) => routeByMr.get(mr.mr_id) ?? []);
  const onRoute = rosterRoutes.filter(isMrOnRouteNow).length;
  const ended = rosterRoutes.filter(hasMrEndedRouteToday).length;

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
        areaNames: mrAreas[mr.mr_id] ?? [],
        assignedAreaCount: mr.assigned_area_count,
        benched: mr.assigned_area_count === 0,
        status,
        met: sameDay ? mr.completed : 0,
        planned: sameDay ? mr.planned : 0,
        didNotMeet: sameDay ? mr.did_not_meet : 0,
        diverted: sameDay ? mr.mr_diverted : 0,
        pobTotalInr: sameDay ? (mr.pob_total_inr ?? null) : null,
        pobOrdersCount: sameDay ? (mr.pob_orders_count ?? null) : null,
      };
    })
    .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.name.localeCompare(b.name));

  const total = Math.max(source.team_today.mr_count, source.team_today.mrs.length);
  const eod = splitEod(team);
  const adHoc = sameDay ? source.team_today.ad_hoc_pending : null;
  const profiles = source.entity_approvals.pending;
  const links = source.link_approvals.pending;
  const pobTotalInr = sameDay ? (source.team_today.pob_total_inr ?? null) : null;
  const pobOrdersCount = sameDay ? (source.team_today.pob_orders_count ?? null) : null;

  return {
    bellCards: resolveBellCards(source.bell_cards, now),
    approvals: {
      adHoc,
      profiles,
      links,
      total: profiles + links + (adHoc ?? 0),
      capped: source.entity_approvals.has_more || source.link_approvals.has_more,
    },
    kpi: {
      activeMrs: sameDay ? { onRoute, ended, total, caption: activeMrsCaption(onRoute, ended, total) } : null,
      visitsToday: sameDay
        ? {
            ...tally(source.team_today.completed, source.team_today.planned),
            doctorsMet: source.team_today.doctors_met ?? null,
            chemistsMet: source.team_today.chemists_met ?? null,
          }
        : null,
      eod: sameDay ? { submitted: eod.submitted.length, pending: eod.pending.length } : null,
      pobToday: {
        totalInr: pobTotalInr,
        ordersCount: pobOrdersCount,
        value: pobTotalInr !== null ? formatInr(pobTotalInr) : "—",
        caption: todaysPobCaption({ totalInr: pobTotalInr, ordersCount: pobOrdersCount, isStaleDay: !sameDay }),
      },
      mtd: sameMonth
        ? {
            ...tally(source.team_mtd.completed, source.team_mtd.planned),
            didNotMeet: source.team_mtd.did_not_meet,
            pobTotalInr: source.team_mtd.pob_total_inr ?? null,
            pobOrdersCount: source.team_mtd.pob_orders_count ?? null,
          }
        : null,
    },
    team,
    teamTruncated: source.team_today.mrs_truncated || source.routes_truncated,
    stale: !sameDay,
    fieldAlerts: sameDay ? source.field_alerts : null,
    upcoming: source.upcoming,
    upcomingHasMore: source.upcoming_has_more,
  };
}
