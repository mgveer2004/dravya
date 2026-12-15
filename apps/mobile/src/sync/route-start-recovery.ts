import type { DevicePlatform } from "@dravya/shared";
import { routeStartToOutboxItem } from "../features/tracker/outbox-mappers";
import { isValidFix } from "../features/tracker/geo";
import type { LocationPing } from "../features/tracker/types";
import {
  enqueueOutboxItem,
  listRouteNotStartedFailures,
  payloadRoutePlanId,
  releaseOutboxBackoff,
  requeueOutboxItems,
  type OutboxClock,
} from "../storage/outbox";
import type { SqlDatabase } from "../storage/sql";

type StartRow = { client_uuid: string; sync_status: string; payload_json: string; created_at: string };

export type ActiveRouteStart = {
  routePlanId: string;
  startedAtMs: number;
  platform: DevicePlatform;
  fix: LocationPing | null;
};

function usableFix(fix: LocationPing | null): LocationPing | null {
  if (!fix || fix.mocked || !isValidFix(fix)) return null;
  return fix;
}

/** The open (or just-ended) local route, when it has a real startedAt. Null when the phone is not on a route. */
export async function readActiveRouteStart(db: SqlDatabase): Promise<ActiveRouteStart | null> {
  const row = await db.getFirstAsync<{ state_json: string }>("SELECT state_json FROM tracker_state LIMIT 1", []);
  if (!row) return null;
  try {
    const state = JSON.parse(row.state_json) as {
      status?: unknown;
      routePlanId?: unknown;
      startedAtMs?: unknown;
      platform?: unknown;
      lastFix?: { lat?: unknown; lng?: unknown; accuracyM?: unknown; timestampMs?: unknown } | null;
    };
    if (state.status !== "TRACKING" && state.status !== "ENDED") return null;
    if (typeof state.routePlanId !== "string" || typeof state.startedAtMs !== "number" || !Number.isFinite(state.startedAtMs)) return null;
    if (state.platform !== "ANDROID" && state.platform !== "IOS") return null;
    const last = state.lastFix;
    const fix: LocationPing | null =
      last && typeof last.lat === "number" && typeof last.lng === "number" && typeof last.accuracyM === "number" && typeof last.timestampMs === "number"
        ? { lat: last.lat, lng: last.lng, accuracyM: last.accuracyM, timestampMs: last.timestampMs, monotonicMs: 0, mocked: false }
        : null;
    return { routePlanId: state.routePlanId, startedAtMs: state.startedAtMs, platform: state.platform, fix };
  } catch {
    return null;
  }
}

async function startRowsFor(db: SqlDatabase, routePlanId: string): Promise<StartRow[]> {
  const rows = await db.getAllAsync<StartRow>(
    "SELECT client_uuid, sync_status, payload_json, created_at FROM local_outbox_queue WHERE event_type = 'ROUTE_START'",
    [],
  );
  return rows.filter((row) => payloadRoutePlanId(row.payload_json) === routePlanId);
}

function newestStart(rows: readonly StartRow[]): StartRow | undefined {
  return [...rows].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))[0];
}

/**
 * Extra ROUTE_START rows the phone may enqueue for one route after the original. A plan that is gone on
 * Postgres then stops in FAILED instead of cycling FAILED → PENDING → FAILED.
 */
export const ROUTE_START_RECOVERY_CAP = 2;

/**
 * Makes sure a ROUTE_START for the active route is waiting to send.
 * A SYNCED start is trusted until the server answers ROUTE_NOT_STARTED (`forceReplay`), which means the
 * stamp was cleared (a re-seed) or the first start never landed. The newest row decides: a PENDING or
 * IN_FLIGHT start is reused, a FAILED start is not retried, and a SYNCED start is replayed at most
 * ROUTE_START_RECOVERY_CAP times.
 */
export async function ensureRouteStartQueued(
  db: SqlDatabase,
  active: ActiveRouteStart,
  clock: OutboxClock,
  forceReplay: boolean,
): Promise<boolean> {
  const rows = await startRowsFor(db, active.routePlanId);
  const newest = newestStart(rows);
  if (newest?.sync_status === "PENDING") {
    await releaseOutboxBackoff(db, [newest.client_uuid]);
    return true;
  }
  if (newest?.sync_status === "IN_FLIGHT") return true;
  if (newest?.sync_status === "FAILED") return false;
  if (newest?.sync_status === "SYNCED" && !forceReplay) return true;
  // The first row is the original start. Each later row is one automatic recovery.
  if (newest && rows.length - 1 >= ROUTE_START_RECOVERY_CAP) return false;

  await enqueueOutboxItem(db, routeStartToOutboxItem({ ...active, fix: usableFix(active.fix) }), clock);
  return true;
}

/**
 * Before a flush: if this phone is on a route, queue ROUTE_START when the server has never accepted one,
 * and put ROUTE_NOT_STARTED rows back on the queue. A server rejection of ROUTE_NOT_STARTED while the
 * local route has startedAt forces a fresh ROUTE_START even if an older one was already SYNCED.
 */
export async function prepareRouteStartFlush(db: SqlDatabase, clock: OutboxClock): Promise<void> {
  const active = await readActiveRouteStart(db);
  if (!active) return;
  const failed = await listRouteNotStartedFailures(db);
  const ready = await ensureRouteStartQueued(db, active, clock, failed.length > 0);
  if (ready && failed.length > 0) await requeueOutboxItems(db, failed);
}
