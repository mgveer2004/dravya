import { distanceM } from "./geo";
import type { LastFix, LocationPing } from "./types";

/**
 * Route breadcrumbs (LOCATION_PING rows in the outbox). The engine still evaluates every OS fix for arrival, dwell and
 * alerts; only the copy kept for the server's route polyline is thinned, so neither a phone resting on a desk with indoor
 * GPS wandering by tens of metres nor a 35 km bike ride queues one row every few seconds.
 */

/** Spacing while moving: a 35 km day leaves ~230 points, plenty for a road-following polyline. */
export const BREADCRUMB_MOVE_M = 150;
/** Slow movement (walking, stop-and-go traffic) still leaves a point once this far after BREADCRUMB_SLOW_INTERVAL_MS. */
export const BREADCRUMB_SLOW_MOVE_M = 50;
export const BREADCRUMB_SLOW_INTERVAL_MS = 60_000;
/** A resting phone still leaves one point this often, so the live map and dwell history never go blank. */
export const BREADCRUMB_STATIONARY_INTERVAL_MS = 10 * 60_000;
/** Only a point this coarse is worth replacing with a much sharper reading of the same spot. */
export const BREADCRUMB_COARSE_ACCURACY_M = 50;

/**
 * True when `fix` should be queued as a breadcrumb after `last` (the previous queued one, null at route start):
 *  - the first fix of the route;
 *  - the stationary keep-alive interval has passed (either direction, so a phone clock change cannot mute it);
 *  - a coarse point (> BREADCRUMB_COARSE_ACCURACY_M) re-read at half the error or better;
 *  - a real move, always further than the two fixes' combined accuracy so overlapping error circles never count:
 *    BREADCRUMB_MOVE_M at any pace, or BREADCRUMB_SLOW_MOVE_M once BREADCRUMB_SLOW_INTERVAL_MS has passed.
 */
export function shouldRecordBreadcrumb(last: LastFix | null, fix: Pick<LocationPing, "lat" | "lng" | "accuracyM" | "timestampMs">): boolean {
  if (!last) return true;
  const elapsedMs = Math.abs(fix.timestampMs - last.timestampMs);
  if (elapsedMs >= BREADCRUMB_STATIONARY_INTERVAL_MS) return true;
  if (last.accuracyM > BREADCRUMB_COARSE_ACCURACY_M && fix.accuracyM <= last.accuracyM / 2) return true;
  const moved = distanceM(last, fix);
  const noise = last.accuracyM + fix.accuracyM;
  if (moved >= Math.max(BREADCRUMB_MOVE_M, noise)) return true;
  return elapsedMs >= BREADCRUMB_SLOW_INTERVAL_MS && moved >= Math.max(BREADCRUMB_SLOW_MOVE_M, noise);
}
