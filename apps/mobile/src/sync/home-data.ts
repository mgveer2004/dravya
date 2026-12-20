import type { AlertListResponse, FieldAlertItem, JointVisitCard, MrPerformanceResponse, TeamSummaryResponse } from "@dravya/shared";
import type { Endpoints } from "../api/endpoints";
import { AccountSuspendedError, ApiError, SessionExpiredError } from "../api/errors";
import type {
  ApprovalListResponse,
  AsmHomeSource,
  BellCard,
  LinkRequestListResponse,
  MrKpiSnapshot,
  NotificationsSnapshot,
  PlannerEventListResponse,
  RoutePlanListResponse,
  SlimFieldAlert,
  TerritorySnapshot,
} from "../api/read-models";
import { bestEffort } from "../api/resilience";
import { loadSnapshot, saveSnapshot, type SnapshotType, type SnapshotValue } from "../storage/home-cache";
import type { SqlDatabase } from "../storage/sql";
import { getCurrentIstDateString, getIstMonthStartString } from "../utils/ist-date";

export const NOTIFICATIONS_PAGE_SIZE = 50;
const APPROVAL_PAGE_SIZE = 100;
const BELL_CARD_LIMIT = 100;
const FIELD_ALERT_LIMIT = 10;
const UPCOMING_LIMIT = 20;
const PLANNER_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;
const EMPTY_PAGE = { items: [], next_cursor: null };

export type Loaded<T> = {
  data: T;
  /** ISO instant the data was downloaded (server fetch time, or the time the cached snapshot was saved). */
  fetchedAt: string;
  fromCache: boolean;
};

type HomeDataEndpoints = Pick<
  Endpoints,
  | "getMyPerformance"
  | "getMyPerformanceUncompared"
  | "getTeamSummary"
  | "getRoutes"
  | "getApprovals"
  | "getLinkRequests"
  | "getJointVisits"
  | "getAlerts"
  | "getPlannerEvents"
  | "getMyTerritories"
  | "getNotifications"
>;

export type HomeDataDeps = {
  getDb: () => Promise<SqlDatabase>;
  endpoints: HomeDataEndpoints;
  now?: () => Date;
};

/* -------------------------------------------------------------------------- */
/* Pure builders (unit-tested): server responses -> encrypted snapshot payloads */
/* -------------------------------------------------------------------------- */

type PerformanceMetrics = Pick<MrPerformanceResponse, "metrics">;

/** Doctors Met + Chemists Met: every MET visit log in the period, planned or ad-hoc. */
export function metVisitCount(performance: PerformanceMetrics): number {
  return performance.metrics.doctorsMet + performance.metrics.chemistsMet;
}

/**
 * Same source as My Performance. Route-target counts (GET /api/reports/mr-summary) skip ad-hoc visits and lose any
 * visit whose route target no longer exists, so Home could read 0 while Performance showed 5.
 */
export function buildMrKpiSnapshot(month: PerformanceMetrics, today: PerformanceMetrics, istDate: string): MrKpiSnapshot {
  return { ist_date: istDate, today_met_visits: metVisitCount(today), month_met_visits: metVisitCount(month) };
}

/** Drops the ASM GPS proof, pins and private coaching note: only what the bell card UI needs is ever persisted. */
export function toBellCard(card: JointVisitCard): BellCard {
  return {
    id: card.id,
    mr_user_id: card.mr_user_id,
    mr_name: card.mr_name,
    target_type: card.target_type,
    target_name: card.target_name,
    status: card.status,
    window_started_at: card.window_started_at,
    window_expires_at: card.window_expires_at,
  };
}

export function toSlimAlert(alert: FieldAlertItem): SlimFieldAlert {
  return {
    id: alert.id,
    alert_type: alert.alert_type,
    subject_user_id: alert.subject_user_id,
    subject_name: alert.subject_name,
    target_name: alert.target_name,
    distance_meters: alert.distance_meters,
    occurred_at: alert.occurred_at,
  };
}

export type AsmHomeSourceInput = {
  istDate: string;
  teamToday: TeamSummaryResponse;
  teamMtd: TeamSummaryResponse;
  routes: RoutePlanListResponse;
  approvals: ApprovalListResponse;
  linkRequests: LinkRequestListResponse;
  jointCards: readonly JointVisitCard[];
  alerts: AlertListResponse | null;
  planner: PlannerEventListResponse | null;
};

type TeamMixAndPob = Pick<TeamSummaryResponse["totals"], "doctors_met" | "chemists_met" | "pob_total_inr" | "pob_orders_count">;

/** Met mix + POB as the server sent them; absent (older server) stays absent rather than becoming a fake 0. */
const mixAndPobOf = (row: TeamMixAndPob): TeamMixAndPob => ({
  doctors_met: row.doctors_met,
  chemists_met: row.chemists_met,
  pob_total_inr: row.pob_total_inr,
  pob_orders_count: row.pob_orders_count,
});

export function buildAsmHomeSource(input: AsmHomeSourceInput): AsmHomeSource {
  const { teamToday, teamMtd, routes, approvals, linkRequests } = input;
  const asmMrCount = teamToday.asms.reduce((sum, asm) => sum + asm.mr_count, 0);

  return {
    ist_date: input.istDate,
    team_today: {
      planned: teamToday.totals.kpi.planned,
      completed: teamToday.totals.kpi.completed,
      ad_hoc_pending: teamToday.totals.kpi.ad_hoc_pending,
      mr_count: Math.max(asmMrCount, teamToday.mrs.length),
      ...mixAndPobOf(teamToday.totals),
      mrs: teamToday.mrs.map((row) => ({
        mr_id: row.mr.id,
        full_name: row.mr.full_name,
        employee_code: row.mr.employee_code,
        assigned_area_count: row.assigned_area_count,
        planned: row.kpi.planned,
        completed: row.kpi.completed,
        did_not_meet: row.kpi.did_not_meet,
        mr_diverted: row.kpi.mr_diverted,
        ...mixAndPobOf(row),
        last_active_at: row.last_active_at,
      })),
      mrs_truncated: teamToday.next_cursor !== null,
    },
    team_mtd: {
      planned: teamMtd.totals.kpi.planned,
      completed: teamMtd.totals.kpi.completed,
      did_not_meet: teamMtd.totals.kpi.did_not_meet,
      ...mixAndPobOf(teamMtd.totals),
    },
    routes_today: routes.items.map((plan) => {
      const planned = plan.stops.filter((stop) => stop.origin !== "MR_AD_HOC");
      return {
        mr_id: plan.mr.id,
        day_type: plan.day_type,
        published: plan.status === "PUBLISHED",
        route_started_at: plan.route_started_at,
        route_ended_at: plan.route_ended_at,
        stop_total: planned.length,
        stop_completed: planned.filter((stop) => stop.status === "COMPLETED").length,
      };
    }),
    routes_truncated: routes.next_cursor !== null,
    // Only PENDING_APPROVAL counts as "awaiting a decision"; PIN_REDROP_REQUIRED waits on the MR, not the ASM.
    entity_approvals: {
      pending: approvals.items.filter((item) => item.status === "PENDING_APPROVAL").length,
      has_more: approvals.next_cursor !== null,
    },
    link_approvals: {
      pending: linkRequests.items.filter((item) => item.status === "PENDING_APPROVAL").length,
      has_more: linkRequests.next_cursor !== null,
    },
    bell_cards: input.jointCards.map(toBellCard),
    field_alerts: input.alerts ? input.alerts.items.map(toSlimAlert) : null,
    upcoming: input.planner
      ? input.planner.items.map((event) => ({ id: event.id, title: event.title, starts_at: event.starts_at, ends_at: event.ends_at, is_all_day: event.is_all_day }))
      : null,
    upcoming_has_more: input.planner?.next_cursor != null,
  };
}

/** A secondary Home read: 4xx, 5xx and contract failures degrade to `fallback`; offline and auth failures still propagate. */
async function secondary<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await bestEffort(promise, fallback);
  } catch (err) {
    if (err instanceof ApiError && err.status >= 500) return fallback;
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/* Loaders with encrypted offline fallback                                    */
/* -------------------------------------------------------------------------- */

export function createHomeData(deps: HomeDataDeps) {
  const now = deps.now ?? (() => new Date());

  /**
   * Fresh server data when reachable (and cached for next time); otherwise the encrypted snapshot, so a screen
   * never turns into a blank error wall in a zero-signal clinic. Account / session failures always propagate.
   */
  const loadWithCache = async <T extends SnapshotType>(
    userId: string,
    type: T,
    fetchFresh: () => Promise<SnapshotValue<T>>,
  ): Promise<Loaded<SnapshotValue<T>>> => {
    const db = await deps.getDb();
    try {
      const data = await fetchFresh();
      const fetchedAt = now();
      await saveSnapshot(db, userId, type, data, fetchedAt).catch(() => undefined);
      return { data, fetchedAt: fetchedAt.toISOString(), fromCache: false };
    } catch (err) {
      if (err instanceof AccountSuspendedError || err instanceof SessionExpiredError) throw err;
      const cached = await loadSnapshot(db, userId, type);
      if (cached) return { data: cached.data, fetchedAt: cached.fetchedAt, fromCache: true };
      throw err;
    }
  };

  /** Reads a snapshot without any network (instant first paint before the refresh lands). */
  const peek = async <T extends SnapshotType>(userId: string, type: T): Promise<Loaded<SnapshotValue<T>> | null> => {
    const cached = await loadSnapshot(await deps.getDb(), userId, type);
    return cached ? { data: cached.data, fetchedAt: cached.fetchedAt, fromCache: true } : null;
  };

  return {
    peek,

    loadMrKpi: (userId: string) =>
      loadWithCache(userId, "MR_KPI", async () => {
        const today = getCurrentIstDateString(now());
        const month = today.slice(0, 7);
        const [monthly, daily] = await Promise.all([
          // Home only reads met counts, so the month-over-month comparison is skipped for both calls.
          deps.endpoints.getMyPerformanceUncompared({ period: "month", month }),
          deps.endpoints.getMyPerformanceUncompared({ period: "today", month }),
        ]);
        return buildMrKpiSnapshot(monthly, daily, today);
      }),

    loadTerritory: (userId: string) =>
      loadWithCache(userId, "TERRITORY", (): Promise<TerritorySnapshot> => deps.endpoints.getMyTerritories()),

    loadNotifications: (userId: string) =>
      loadWithCache(userId, "NOTIFICATIONS", async (): Promise<NotificationsSnapshot> => {
        const page = await deps.endpoints.getNotifications({ limit: NOTIFICATIONS_PAGE_SIZE });
        return { items: page.items, unread_count: page.unread_count, next_cursor: page.next_cursor };
      }),

    loadAsmHome: (userId: string) =>
      loadWithCache(userId, "ASM_HOME", async () => {
        const instant = now();
        const istDate = getCurrentIstDateString(instant);
        const e = deps.endpoints;

        const plannerFrom = instant.toISOString();
        const plannerTo = new Date(instant.getTime() + PLANNER_WINDOW_DAYS * DAY_MS).toISOString();

        // One parallel round trip. MR Area names come from the shared territory query, and bell cards render
        // straight from the joint-visit payload (no per-card doctor / chemist lookups).
        const [teamToday, teamMtd, routes, approvals, linkRequests, joint, alerts, planner] = await Promise.all([
          e.getTeamSummary({ from: istDate, to: istDate, limit: 100 }),
          e.getTeamSummary({ from: getIstMonthStartString(instant), to: istDate, limit: 1 }),
          e.getRoutes({ from: istDate, to: istDate, limit: 100 }),
          secondary<ApprovalListResponse>(e.getApprovals({ status: "PENDING_APPROVAL", limit: APPROVAL_PAGE_SIZE }), EMPTY_PAGE),
          secondary<LinkRequestListResponse>(e.getLinkRequests({ status: "PENDING_APPROVAL", limit: APPROVAL_PAGE_SIZE }), EMPTY_PAGE),
          secondary(e.getJointVisits({ status: "PENDING", limit: BELL_CARD_LIMIT }), { items: [], nextCursor: null }),
          secondary<AlertListResponse | null>(e.getAlerts({ from: istDate, to: istDate, limit: FIELD_ALERT_LIMIT }), null),
          secondary<PlannerEventListResponse | null>(e.getPlannerEvents({ from: plannerFrom, to: plannerTo, limit: UPCOMING_LIMIT }), null),
        ]);

        return buildAsmHomeSource({ istDate, teamToday, teamMtd, routes, approvals, linkRequests, jointCards: joint.items, alerts, planner });
      }),
  };
}

export type HomeData = ReturnType<typeof createHomeData>;