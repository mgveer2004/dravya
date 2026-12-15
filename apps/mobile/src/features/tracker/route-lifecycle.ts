import { loadMorningPrefetch } from "../../storage/home-cache";
import type { SqlDatabase } from "../../storage/sql";
import { getCurrentIstDateString } from "../../utils/ist-date";

/** Mirrors the 10:00 PM IST pg_cron auto-close. */
const ROUTE_CUTOFF_IST_TIME = "T22:00:00+05:30";

/**
 * 22:00 IST on the IST calendar day of `startedAtMs`.
 * A session that began before this instant can be closed by the cron; one that began after it cannot
 * (the job has already passed).
 */
export const routeCutoffMs = (startedAtMs: number): number =>
  Date.parse(`${getCurrentIstDateString(new Date(startedAtMs))}${ROUTE_CUTOFF_IST_TIME}`);

/** What today's downloaded bundle says about one plan. UNKNOWN means that plan is not in today's cache. */
export type CachedRoutePhase = "ACTIVE" | "ENDED" | "NOT_STARTED" | "UNKNOWN";

export async function loadCachedRoutePhase(db: SqlDatabase, userId: string, routePlanId: string, now: Date): Promise<CachedRoutePhase> {
  const cached = await loadMorningPrefetch(db, userId, getCurrentIstDateString(now));
  const plan = cached?.payload.route_plans.find((item) => item.id === routePlanId);
  if (!plan) return "UNKNOWN";
  if (plan.route_ended_at) return "ENDED";
  if (plan.route_started_at) return "ACTIVE";
  return "NOT_STARTED";
}

/**
 * Whether a TRACKING session is still the live route.
 * The 10 PM job only closes routes that had already started. A bundle that still says ACTIVE or NOT_STARTED
 * wins over the clock, and a session that itself started after 22:00 IST was never closed by that job.
 * With no bundle, a session left open from earlier in the day is dropped so tracking does not run all night.
 */
export function sessionSurvivesCutoff(input: {
  phase: CachedRoutePhase;
  startedAtMs: number;
  nowMs: number;
  planMarkedStarted: boolean;
}): boolean {
  if (input.phase === "ENDED") return false;
  const cutoff = routeCutoffMs(input.startedAtMs);
  if (input.nowMs < cutoff) return true;
  if (input.phase === "ACTIVE" || input.phase === "NOT_STARTED" || input.planMarkedStarted) return true;
  return input.startedAtMs >= cutoff;
}

/** Local tracker vs the bundle. Home, Today's Stop List, and the map all use this. */
export type RouteEntry = "START" | "RESUME" | "SUMMARY";
export type RouteDayStatus = "PLANNED" | "IN_PROGRESS" | "COMPLETED";
export type LocalTrackingStatus = "OPEN" | "ENDED" | null;

/**
 * Server COMPLETED and a local ENDED both close the day.
 * A server route that is already in progress is Resume even when Sign Out wiped the local session.
 * A local OPEN session is Resume even before that start has reached the server.
 */
export function resolveRouteEntry(homeStatus: RouteDayStatus | null, trackingStatus: LocalTrackingStatus): RouteEntry {
  if (homeStatus === "COMPLETED" || trackingStatus === "ENDED") return "SUMMARY";
  if (homeStatus === "IN_PROGRESS" || trackingStatus === "OPEN") return "RESUME";
  return "START";
}

export function navigationButtonLabel(entry: RouteEntry): "Start Navigation" | "Resume Navigation" {
  return entry === "RESUME" ? "Resume Navigation" : "Start Navigation";
}

/** The map may open only after this process has published a TRACKING session for this plan. */
export function publishedTrackingSession(
  snapshot: { hydrated: boolean; state: { status: string; routePlanId: string } | null },
  planId: string,
): boolean {
  return snapshot.hydrated && snapshot.state?.status === "TRACKING" && snapshot.state.routePlanId === planId;
}

/**
 * What a screen should render. Once the runtime has published (including "no route"), that snapshot wins.
 * A SQLite read is only a stand-in before the first publish — it must not resurrect a session the runtime
 * has already cleared.
 */
export function selectDisplayedTracker<TState, TConfig>(
  snapshot: { hydrated: boolean; state: TState | null; config: TConfig },
  sqlite: { state: TState | null; config: TConfig } | null,
): { state: TState | null; config: TConfig; hydrated: boolean } {
  if (snapshot.hydrated) return { state: snapshot.state, config: snapshot.config, hydrated: true };
  if (!sqlite) return { state: null, config: snapshot.config, hydrated: false };
  return { state: sqlite.state, config: sqlite.config, hydrated: true };
}
