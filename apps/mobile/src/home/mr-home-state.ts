import type { CustomerStatus, RouteDayType } from "@dravya/shared";
import type { MorningPrefetchPayload, MrKpiSnapshot, RoutePlan, RouteStop } from "../api/read-models";
import type { PrefetchResult } from "../sync/morning-prefetch";
import { formatIstTime } from "../utils/ist-date";
import { computeMetRate } from "./kpi";

export const NEXT_UP_COUNT = 3;

export type RouteStatus = "PLANNED" | "IN_PROGRESS" | "COMPLETED";

/** One stop as the Home card and Today's Stop List show it (the stop's primary doctor / chemist). */
export type StopView = {
  stopId: string;
  sequence: number;
  entityName: string;
  entityType: "DOCTOR" | "CHEMIST";
  /** NEW / EXISTING lifecycle badge; chemists only. */
  customerStatus: CustomerStatus | null;
  microAreaName: string | null;
  linkedChemistCount: number;
  adHoc: boolean;
  /** Stop status from the server: PLANNED, ARRIVED, COMPLETED, MR_DIVERTED, EOD_AUTO_DIVERT. */
  status: string;
  /** COMPLETED, MR_DIVERTED or EOD_AUTO_DIVERT: nothing left to do here. */
  closed: boolean;
};

export type NoRouteReason = "NOT_DOWNLOADED" | "NONE_SCHEDULED" | "OFF_DAY" | "EMPTY";

export type MrHomeState =
  | { kind: "BENCHED" }
  | { kind: "NO_ROUTE"; reason: NoRouteReason; dayType: RouteDayType | null }
  | {
      kind: "ROUTE";
      status: RouteStatus;
      planId: string;
      istDate: string;
      areaLabel: string | null;
      totalStops: number;
      completedStops: number;
      /** completedStops / totalStops, 0..1. */
      progress: number;
      doctorCount: number;
      chemistCount: number;
      linkedChemistCount: number;
      nextUp: StopView[];
      stops: StopView[];
    };

const CLOSED_STOP_STATUSES: ReadonlySet<string> = new Set(["COMPLETED", "MR_DIVERTED", "EOD_AUTO_DIVERT"]);

export function resolveRouteStatus(plan: Pick<RoutePlan, "route_started_at" | "route_ended_at">): RouteStatus {
  if (plan.route_ended_at) return "COMPLETED";
  if (plan.route_started_at) return "IN_PROGRESS";
  return "PLANNED";
}

function toStopView(stop: RouteStop, details: MorningPrefetchPayload["entity_details"]): StopView {
  // The API orders targets doctor-first; the first one is the stop's headline entity.
  const primary = stop.targets[0];
  const entityId = primary?.doctor_id ?? primary?.chemist_id ?? null;
  const detail = entityId ? details[entityId] : undefined;
  const isChemist = primary?.target_type === "CHEMIST";
  return {
    stopId: stop.id,
    sequence: stop.sequence,
    entityName: primary?.name ?? "Unnamed",
    entityType: isChemist ? "CHEMIST" : "DOCTOR",
    customerStatus: isChemist ? (detail?.customer_status ?? null) : null,
    microAreaName: detail?.micro_area_name ?? null,
    linkedChemistCount: stop.targets.filter((t) => t.target_type === "CHEMIST" && t.is_linked_chemist).length,
    adHoc: stop.origin === "MR_AD_HOC",
    status: stop.status,
    closed: CLOSED_STOP_STATUSES.has(stop.status),
  };
}

function resolveAreaLabel(payload: MorningPrefetchPayload): string | null {
  const names = (payload.territory?.areas ?? []).map((a) => a.name);
  if (names.length > 0) return names.length === 1 ? (names[0] as string) : `${names[0]} +${names.length - 1}`;
  for (const detail of Object.values(payload.entity_details)) if (detail.area_name) return detail.area_name;
  return null;
}

export type ResolveMrHomeInput = {
  /** `territory.is_benched` from GET /api/me (0 assigned Areas). */
  isBenched: boolean;
  /** Today's bundle, or null when none is cached yet. */
  payload: MorningPrefetchPayload | null;
  todayIst: string;
};

/**
 * Which of the Home hero states to show.
 *   BENCHED   no assigned Areas: nothing else matters (no route, no Add Doctor / Chemist)
 *   NO_ROUTE  no published WORKDAY with stops today (or the bundle isn't downloaded yet)
 *   ROUTE     PLANNED / IN_PROGRESS / COMPLETED with progress, breakdown chips and the Next Up preview
 * Progress counts COMPLETED stops over all ASM-planned stops; unapproved MR ad-hoc stops never inflate the total.
 */
export function resolveMrHomeState({ isBenched, payload, todayIst }: ResolveMrHomeInput): MrHomeState {
  if (isBenched) return { kind: "BENCHED" };
  if (!payload || payload.ist_date !== todayIst) return { kind: "NO_ROUTE", reason: "NOT_DOWNLOADED", dayType: null };

  const plan = payload.route_plans.find((p) => p.plan_date === todayIst && p.status === "PUBLISHED");
  if (!plan) return { kind: "NO_ROUTE", reason: "NONE_SCHEDULED", dayType: null };
  if (plan.day_type !== "WORKDAY") return { kind: "NO_ROUTE", reason: "OFF_DAY", dayType: plan.day_type };
  if (plan.stops.length === 0) return { kind: "NO_ROUTE", reason: "EMPTY", dayType: plan.day_type };

  const stops = [...plan.stops].sort((a, b) => a.sequence - b.sequence).map((s) => toStopView(s, payload.entity_details));
  const planned = stops.filter((s) => !s.adHoc);
  const completedStops = planned.filter((s) => s.status === "COMPLETED").length;
  const status = resolveRouteStatus(plan);

  const targets = plan.stops.flatMap((s) => s.targets);
  const nextUp = (status === "COMPLETED" ? stops : stops.filter((s) => !s.closed)).slice(0, NEXT_UP_COUNT);

  return {
    kind: "ROUTE",
    status,
    planId: plan.id,
    istDate: plan.plan_date,
    areaLabel: resolveAreaLabel(payload),
    totalStops: planned.length,
    completedStops,
    progress: planned.length === 0 ? 0 : completedStops / planned.length,
    doctorCount: targets.filter((t) => t.target_type === "DOCTOR").length,
    chemistCount: targets.filter((t) => t.target_type === "CHEMIST" && !t.is_linked_chemist).length,
    linkedChemistCount: targets.filter((t) => t.target_type === "CHEMIST" && t.is_linked_chemist).length,
    nextUp,
    stops,
  };
}

/* -------------------------------------------------------------------------- */
/* Prefetch status strip                                                      */
/* -------------------------------------------------------------------------- */

export type PrefetchStrip =
  | { kind: "CHECKING" }
  | { kind: "SYNCED"; message: string; timeLabel: string }
  | { kind: "OFFLINE_CACHED"; message: string; timeLabel: string }
  | { kind: "NOT_DOWNLOADED"; message: string };

export function resolvePrefetchStrip(result: PrefetchResult | null, isOnline: boolean | null): PrefetchStrip {
  if (!result) return { kind: "CHECKING" };
  if (result.status === "NOT_DOWNLOADED" || !result.payload || !result.fetchedAt) {
    return { kind: "NOT_DOWNLOADED", message: "Today's route isn't cached offline yet" };
  }
  const timeLabel = formatIstTime(result.fetchedAt);
  if (result.status === "CACHED_OFFLINE" || isOnline === false) {
    return { kind: "OFFLINE_CACHED", timeLabel, message: `Offline Mode • Using ${timeLabel} Route Bundle` };
  }
  return { kind: "SYNCED", timeLabel, message: `Offline Route Ready • Synced ${timeLabel}` };
}

/* -------------------------------------------------------------------------- */
/* KPI strip                                                                  */
/* -------------------------------------------------------------------------- */

export type MrKpiView = {
  todayDone: number | null;
  todayPlanned: number | null;
  mtdVisits: number | null;
  /** Whole percent, null when there are no closed visits yet. */
  metRate: number | null;
  /** True when the numbers come from an older day / month than today. */
  stale: boolean;
};

/** A cached KPI snapshot from another IST day must not show yesterday's "Today" or last month's MTD as current. */
export function resolveMrKpi(snapshot: MrKpiSnapshot | null, todayIst: string): MrKpiView {
  if (!snapshot) return { todayDone: null, todayPlanned: null, mtdVisits: null, metRate: null, stale: false };
  const sameDay = snapshot.ist_date === todayIst;
  const sameMonth = snapshot.ist_date.slice(0, 7) === todayIst.slice(0, 7);
  return {
    todayDone: sameDay ? snapshot.today_completed : null,
    todayPlanned: sameDay ? snapshot.today_planned : null,
    mtdVisits: sameMonth ? snapshot.mtd_visits : null,
    metRate: sameMonth ? computeMetRate(snapshot.mtd_visits, snapshot.mtd_did_not_meet) : null,
    stale: !sameDay,
  };
}
