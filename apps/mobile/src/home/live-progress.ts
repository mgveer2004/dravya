import type { MorningPrefetchPayload, RoutePlan, RouteStop } from "../api/read-models";

/**
 * The slice of tracker state Home needs. TrackerState satisfies it, and tests can pass this without a full route.
 * Outcomes are route_stop_targets ids.
 */
export type TrackerResolutionSource = {
  routePlanId: string;
  status: "TRACKING" | "ENDED";
  startedAtMs: number;
  endedAtMs: number | null;
  stops: readonly {
    isAdHoc: boolean;
    entities: readonly { entityId: string; outcome: string | null }[];
  }[];
};

const WORKED = new Set(["ON_SITE", "SUBMITTED_VIA_WATERMARK", "DID_NOT_MEET", "LEFT_WITHOUT_SUBMIT"]);
const MET = new Set(["ON_SITE", "SUBMITTED_VIA_WATERMARK"]);

/** Same roll-up the server applies in refreshStops, so a local submit moves the stop off PLANNED immediately. */
function rolledStopStatus(previous: string, statuses: readonly string[]): string {
  const open = statuses.filter((status) => status === "PLANNED").length;
  if (open > 0) {
    const moved = statuses.some((status) => status !== "PLANNED");
    if (!moved) return previous;
    if (previous === "PLANNED" || previous === "COMPLETED" || previous === "MR_DIVERTED" || previous === "EOD_AUTO_DIVERT") return "ARRIVED";
    return previous;
  }
  if (statuses.some((status) => WORKED.has(status))) return "COMPLETED";
  if (statuses.some((status) => status === "MR_DIVERTED")) return "MR_DIVERTED";
  if (statuses.length > 0 && statuses.every((status) => status === "EOD_AUTO_DIVERT")) return "EOD_AUTO_DIVERT";
  return previous;
}

function applyStop(stop: RouteStop, outcomes: ReadonlyMap<string, string>): RouteStop {
  let changed = false;
  const targets = stop.targets.map((target) => {
    const outcome = outcomes.get(target.id);
    if (!outcome || outcome === target.status) return target;
    changed = true;
    return { ...target, status: outcome };
  });
  if (!changed) return stop;
  return { ...stop, targets, status: rolledStopStatus(stop.status, targets.map((target) => target.status)) };
}

/**
 * Paints SQLite visit outcomes onto the cached morning bundle. The bundle is downloaded once and stays PLANNED
 * until a forced refresh, so Home and Today's Summary would otherwise keep showing 0 / Planned after a submit.
 * A refreshed bundle already carries the server status; the same outcome does not change the row.
 */
export function applyTrackerResolutions<T extends MorningPrefetchPayload>(payload: T | null, tracker: TrackerResolutionSource | null): T | null {
  if (!payload || !tracker) return payload;
  const planIndex = payload.route_plans.findIndex((plan) => plan.id === tracker.routePlanId);
  if (planIndex < 0) return payload;

  const outcomes = new Map<string, string>();
  for (const stop of tracker.stops) {
    for (const entity of stop.entities) {
      if (entity.outcome) outcomes.set(entity.entityId, entity.outcome);
    }
  }

  const plan = payload.route_plans[planIndex] as RoutePlan;
  const stops = plan.stops.map((stop) => applyStop(stop, outcomes));
  const startedAt = plan.route_started_at ?? new Date(tracker.startedAtMs).toISOString();
  const endedAt = tracker.status === "ENDED" ? (plan.route_ended_at ?? new Date(tracker.endedAtMs ?? tracker.startedAtMs).toISOString()) : plan.route_ended_at;
  const nextPlan: RoutePlan = { ...plan, stops, route_started_at: startedAt, route_ended_at: endedAt };
  if (nextPlan.route_started_at === plan.route_started_at && nextPlan.route_ended_at === plan.route_ended_at && stops.every((stop, index) => stop === plan.stops[index])) {
    return payload;
  }
  const routePlans = payload.route_plans.slice();
  routePlans[planIndex] = nextPlan;
  return { ...payload, route_plans: routePlans };
}

/** Met visits recorded on this phone for today's plan, excluding unapproved ad-hoc stops. Matches the KPI `completed` set. */
export function countLocalMetVisits(tracker: TrackerResolutionSource | null, planId: string | null): number {
  if (!tracker || !planId || tracker.routePlanId !== planId) return 0;
  let met = 0;
  for (const stop of tracker.stops) {
    if (stop.isAdHoc) continue;
    for (const entity of stop.entities) {
      if (entity.outcome && MET.has(entity.outcome)) met += 1;
    }
  }
  return met;
}

/**
 * Month Visits from the KPI snapshot, plus met visits that exist only on the phone.
 * `serverTodayMet` is today's completed count already inside `mtdVisits`. After pull-to-refresh that equals the
 * local count and the delta is 0, so a visit is never added twice.
 */
export function mergeMonthVisits(mtdVisits: number | null, serverTodayMet: number | null, localTodayMet: number): number | null {
  if (mtdVisits === null && localTodayMet <= 0) return null;
  return (mtdVisits ?? 0) + Math.max(0, localTodayMet - (serverTodayMet ?? 0));
}
