import type { CustomerStatus, RouteDayType } from "@dravya/shared";
import type { MorningPrefetchPayload, MrKpiSnapshot, RoutePlan, RouteStop } from "../api/read-models";
import type { PrefetchResult } from "../sync/morning-prefetch";
import { formatIstTime } from "../utils/ist-date";
export const NEXT_UP_COUNT = 3;

export type RouteStatus = "PLANNED" | "IN_PROGRESS" | "COMPLETED";

/** What Today's Summary and the stop list print on a visit. VISITED / DID_NOT_MEET replace the old "Completed" rollup. */
export const VISIT_PILLS = ["PLANNED", "ARRIVED", "VISITED", "DID_NOT_MEET", "MR_DIVERTED", "EOD_AUTO_DIVERT"] as const;
export type VisitPill = (typeof VISIT_PILLS)[number];

/** Badge the route card shows. IN_PROGRESS is the in-app name for a started route; the MR reads it as ACTIVE. */
export function routeStatusLabel(status: RouteStatus): "PLANNED" | "ACTIVE" | "COMPLETED" {
  if (status === "COMPLETED") return "COMPLETED";
  if (status === "IN_PROGRESS") return "ACTIVE";
  return "PLANNED";
}

const MET_TARGET_STATUSES: ReadonlySet<string> = new Set(["ON_SITE", "SUBMITTED_VIA_WATERMARK"]);

/**
 * Pill for one doctor or chemist. The target's own outcome wins, so a linked chemist stays Planned after the
 * doctor on the same stop is visited. A stop the server already rolled up to COMPLETED (target still PLANNED on
 * an older bundle) reads as Visited; a diverted or end-of-day stop reads as that outcome.
 */
export function visitPill(targetStatus: string, stopStatus: string): VisitPill {
  if (MET_TARGET_STATUSES.has(targetStatus)) return "VISITED";
  if (targetStatus === "DID_NOT_MEET") return "DID_NOT_MEET";
  if (targetStatus === "MR_DIVERTED") return "MR_DIVERTED";
  if (targetStatus === "LEFT_WITHOUT_SUBMIT" || targetStatus === "EOD_AUTO_DIVERT") return "EOD_AUTO_DIVERT";
  if (targetStatus === "ARRIVED") return "ARRIVED";
  if (stopStatus === "MR_DIVERTED") return "MR_DIVERTED";
  if (stopStatus === "EOD_AUTO_DIVERT") return "EOD_AUTO_DIVERT";
  if (stopStatus === "COMPLETED") return "VISITED";
  return "PLANNED";
}

/**
 * A worked visit: met (Visited) or Did Not Meet. A formal divert, an auto-divert after leaving the doorstep
 * (LEFT_WITHOUT_SUBMIT) and an end-of-day close were never visited, so they are not "completed".
 */
export function visitCountsComplete(targetStatus: string, stopStatus: string): boolean {
  if (targetStatus === "LEFT_WITHOUT_SUBMIT") return false;
  const pill = visitPill(targetStatus, stopStatus);
  return pill === "VISITED" || pill === "DID_NOT_MEET";
}

/** Skipped by the MR (formal divert) or auto-diverted after leaving the doorstep without submitting. */
export function visitCountsDiverted(targetStatus: string, stopStatus: string): boolean {
  return targetStatus === "LEFT_WITHOUT_SUBMIT" || visitPill(targetStatus, stopStatus) === "MR_DIVERTED";
}

/** `0 of 7 stops completed · 1 diverted` (Home hero and Today's Summary); the diverted part only when there is one. */
export function stopProgressLabel(completed: number, total: number, diverted = 0): string {
  const base = `${completed} of ${total} stop${total === 1 ? "" : "s"} completed`;
  return diverted > 0 ? `${base} · ${diverted} diverted` : base;
}

export type LinkedChemistView = {
  targetId: string;
  name: string;
  status: VisitPill;
};

/**
 * One visit the MR can see: a doctor (including a second doctor on a shared hospital gate) or a standalone chemist.
 * Linked chemists stay on the doctor's row and never become their own stop.
 */
export type StopView = {
  /** Stable list key. Two doctors on one gate share a stop id, so this is the target id. */
  rowId: string;
  stopId: string;
  targetId: string;
  /** route_plan_stops.sequence. Shared by every row of one stop (two doctors on a gate), so never shown as a number. */
  sequence: number;
  /** 1-based position in the rendered list: always unique and gap-free (1, 2, 3 …), ad-hoc rows included. */
  number: number;
  entityName: string;
  entityType: "DOCTOR" | "CHEMIST";
  /** NEW / EXISTING lifecycle badge; chemists only. */
  customerStatus: CustomerStatus | null;
  microAreaName: string | null;
  linkedChemistCount: number;
  linkedChemists: LinkedChemistView[];
  adHoc: boolean;
  status: VisitPill;
  /** Nothing left to do on this visit. */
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
      /** Visited or Did Not Meet. Diverted and end-of-day closes never count. */
      completedStops: number;
      /** Formally diverted or auto-diverted (left the doorstep without submitting). */
      divertedStops: number;
      /** completedStops / totalStops, 0..1. */
      progress: number;
      doctorCount: number;
      chemistCount: number;
      linkedChemistCount: number;
      nextUp: StopView[];
      stops: StopView[];
    };

export function resolveRouteStatus(plan: Pick<RoutePlan, "route_started_at" | "route_ended_at">): RouteStatus {
  if (plan.route_ended_at) return "COMPLETED";
  if (plan.route_started_at) return "IN_PROGRESS";
  return "PLANNED";
}

const isLinkedChemist = (target: RouteStop["targets"][number]) => target.target_type === "CHEMIST" && target.is_linked_chemist;

function linkedChemistView(target: RouteStop["targets"][number], stopStatus: string): LinkedChemistView {
  return { targetId: target.id, name: target.name ?? "Linked chemist", status: visitPill(target.status, stopStatus) };
}

function toVisitRow(
  stop: RouteStop,
  target: RouteStop["targets"][number],
  details: MorningPrefetchPayload["entity_details"],
  linkedChemists: LinkedChemistView[],
): Omit<StopView, "number"> {
  const subjectId = target.doctor_id ?? target.chemist_id;
  const detail = subjectId ? details[subjectId] : undefined;
  const isChemist = target.target_type === "CHEMIST";
  const status = visitPill(target.status, stop.status);
  return {
    rowId: target.id,
    stopId: stop.id,
    targetId: target.id,
    sequence: stop.sequence,
    entityName: target.name ?? "Unnamed",
    entityType: isChemist ? "CHEMIST" : "DOCTOR",
    customerStatus: isChemist ? (detail?.customer_status ?? null) : null,
    microAreaName: detail?.micro_area_name ?? null,
    linkedChemistCount: linkedChemists.length,
    linkedChemists,
    adHoc: stop.origin === "MR_AD_HOC",
    status,
    closed: status !== "PLANNED" && status !== "ARRIVED",
  };
}

function targetMatches(plan: RoutePlan, stopId: string, targetId: string, test: (targetStatus: string, stopStatus: string) => boolean): boolean {
  const stop = plan.stops.find((candidate) => candidate.id === stopId);
  const target = stop?.targets.find((candidate) => candidate.id === targetId);
  return Boolean(target && stop && test(target.status, stop.status));
}

/** Counted rows (and their linked chemists) whose target satisfies `test`. */
function countTargets(plan: RoutePlan, rows: readonly StopView[], test: (targetStatus: string, stopStatus: string) => boolean): number {
  return rows.reduce(
    (sum, row) =>
      sum +
      (targetMatches(plan, row.stopId, row.targetId, test) ? 1 : 0) +
      row.linkedChemists.filter((chemist) => targetMatches(plan, row.stopId, chemist.targetId, test)).length,
    0,
  );
}

/**
 * Every doctor on a stop is its own row (a shared main gate has two doctors and one pin). Linked chemists hang off
 * the first row and stay collapsed there. Standalone chemists are their own rows. The list is what Home and
 * Today's Summary render. The stop total counts every doctor, standalone chemist and linked chemist, because
 * each has its own GPS pin and audit form. Doctors (N) stays the doctor-row count.
 */
export function projectRoute(plan: RoutePlan, details: MorningPrefetchPayload["entity_details"]) {
  const built: Omit<StopView, "number">[] = [];
  let doctorsMet = 0;
  let chemistsMet = 0;
  for (const stop of [...plan.stops].sort((a, b) => a.sequence - b.sequence)) {
    const doctors = stop.targets.filter((target) => target.target_type === "DOCTOR");
    const linked = stop.targets.filter(isLinkedChemist);
    const standalone = stop.targets.filter((target) => target.target_type === "CHEMIST" && !target.is_linked_chemist);
    const linkedViews = linked.map((target) => linkedChemistView(target, stop.status));
    const anchors = doctors.length > 0 ? doctors : standalone;
    const extras = doctors.length > 0 ? standalone : [];
    if (anchors.length === 0) {
      for (const target of linked) built.push(toVisitRow(stop, target, details, []));
    } else {
      anchors.forEach((target, index) => built.push(toVisitRow(stop, target, details, index === 0 ? linkedViews : [])));
      for (const target of extras) built.push(toVisitRow(stop, target, details, []));
    }
    if (stop.origin === "MR_AD_HOC") continue;
    for (const target of stop.targets) {
      if (!MET_TARGET_STATUSES.has(target.status)) continue;
      if (target.target_type === "DOCTOR") doctorsMet += 1;
      else chemistsMet += 1;
    }
  }

  const rows: StopView[] = built.map((row, index) => ({ ...row, number: index + 1 }));
  const counted = rows.filter((row) => !row.adHoc);
  const linkedChemistCount = counted.reduce((sum, row) => sum + row.linkedChemists.length, 0);
  return {
    rows,
    totalStops: counted.length + linkedChemistCount,
    completedStops: countTargets(plan, counted, visitCountsComplete),
    divertedStops: countTargets(plan, counted, visitCountsDiverted),
    doctorsMet,
    chemistsMet,
    doctorCount: counted.filter((row) => row.entityType === "DOCTOR").length,
    chemistCount: counted.filter((row) => row.entityType === "CHEMIST").length,
    linkedChemistCount,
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
 *   ROUTE     PLANNED / ACTIVE / COMPLETED with progress, breakdown chips and the Next Up preview
 * The stop total counts every doctor, standalone chemist and linked chemist. Doctors (N) stays the doctor-row
 * count. Linked chemists stay nested on the doctor's row. Unapproved ad-hoc stops never inflate the total.
 * The route reads COMPLETED once it has ended or every counted visit, including linked chemists, is closed.
 */
export function resolveMrHomeState({ isBenched, payload, todayIst }: ResolveMrHomeInput): MrHomeState {
  if (isBenched) return { kind: "BENCHED" };
  // A cached bundle from an earlier IST day (yesterday's route, opened offline this morning) is not today's route.
  if (!payload || payload.ist_date !== todayIst) return { kind: "NO_ROUTE", reason: "NOT_DOWNLOADED", dayType: null };

  const plan = payload.route_plans.find((p) => p.plan_date === todayIst && p.status === "PUBLISHED");
  if (!plan) return { kind: "NO_ROUTE", reason: "NONE_SCHEDULED", dayType: null };
  if (plan.day_type !== "WORKDAY") return { kind: "NO_ROUTE", reason: "OFF_DAY", dayType: plan.day_type };
  if (plan.stops.length === 0) return { kind: "NO_ROUTE", reason: "EMPTY", dayType: plan.day_type };

  const projected = projectRoute(plan, payload.entity_details);
  let status = resolveRouteStatus(plan);
  const counted = projected.rows.filter((row) => !row.adHoc);
  const linkedOpen = counted.some((row) => row.linkedChemists.some((chemist) => chemist.status === "PLANNED" || chemist.status === "ARRIVED"));
  if (status !== "COMPLETED" && counted.length > 0 && counted.every((row) => row.closed) && !linkedOpen) status = "COMPLETED";
  const nextUp = (status === "COMPLETED" ? projected.rows : projected.rows.filter((row) => !row.closed)).slice(0, NEXT_UP_COUNT);

  return {
    kind: "ROUTE",
    status,
    planId: plan.id,
    istDate: plan.plan_date,
    areaLabel: resolveAreaLabel(payload),
    totalStops: projected.totalStops,
    completedStops: projected.completedStops,
    divertedStops: projected.divertedStops,
    progress: projected.totalStops === 0 ? 0 : projected.completedStops / projected.totalStops,
    doctorCount: projected.doctorCount,
    chemistCount: projected.chemistCount,
    linkedChemistCount: projected.linkedChemistCount,
    nextUp,
    stops: projected.rows,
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
  mtdVisits: number | null;
  /** True when the numbers come from an older day / month than today. */
  stale: boolean;
};

/** A cached KPI snapshot from another IST day must not show yesterday's "Today" or last month's MTD as current. */
export function resolveMrKpi(snapshot: MrKpiSnapshot | null, todayIst: string): MrKpiView {
  if (!snapshot) return { todayDone: null, mtdVisits: null, stale: false };
  const sameDay = snapshot.ist_date === todayIst;
  const sameMonth = snapshot.ist_date.slice(0, 7) === todayIst.slice(0, 7);
  return {
    todayDone: sameDay ? snapshot.today_met_visits : null,
    mtdVisits: sameMonth ? snapshot.month_met_visits : null,
    stale: !sameDay,
  };
}
