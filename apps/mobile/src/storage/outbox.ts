import {
  SYNC_BATCH_MAX_ITEMS,
  SYNC_EVENT_PRIORITY,
  SYNC_EVENT_TYPES,
  SyncItemSchema,
  type SyncEventType,
  type SyncItem,
  type SyncItemOf,
  type SyncItemResult,
} from "@dravya/shared";
import type { SqlDatabase } from "./sql";

export const OUTBOX_STATUSES = ["PENDING", "IN_FLIGHT", "SYNCED", "FAILED"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const SYNC_JITTER_MIN_MS = 1000;
export const SYNC_JITTER_MAX_MS = 5000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 30 * 60_000;
const LAST_ERROR_MAX = 200;

export type OutboxRow = {
  client_uuid: string;
  priority: number;
  event_type: SyncEventType;
  occurred_at: string;
  payload_json: string;
  sync_status: OutboxStatus;
  attempt_count: number;
  next_retry_at: string | null;
  created_at: string;
  last_error: string | null;
};

export type NewOutboxItem<T extends SyncEventType = SyncEventType> = {
  event_type: T;
  occurred_at: string;
  payload: SyncItemOf<T>["payload"];
};

export type OutboxClock = { newUuid: () => string; now?: () => Date };

/**
 * Validates the item against the shared sync contract and appends it. Priority comes from SYNC_EVENT_PRIORITY in
 * @dravya/shared (1 = visit submissions … 4 = GPS pings), never from the caller.
 */
export async function enqueueOutboxItem<T extends SyncEventType>(
  db: SqlDatabase,
  item: NewOutboxItem<T>,
  clock: OutboxClock,
): Promise<string> {
  const clientUuid = clock.newUuid();
  const parsed = SyncItemSchema.parse({
    client_uuid: clientUuid,
    event_type: item.event_type,
    occurred_at: item.occurred_at,
    payload: item.payload,
  });
  const now = (clock.now ?? (() => new Date()))();
  await db.runAsync(
    `INSERT INTO local_outbox_queue (client_uuid, priority, event_type, occurred_at, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      parsed.client_uuid,
      SYNC_EVENT_PRIORITY[parsed.event_type],
      parsed.event_type,
      parsed.occurred_at,
      JSON.stringify(parsed.payload),
      now.toISOString(),
    ],
  );
  return parsed.client_uuid;
}

/**
 * Due PENDING sync-batch rows in dispatch order: priority 1 → 4, then oldest first. At most SYNC_BATCH_MAX_ITEMS.
 * Only the TRD sync event types qualify: entity submissions in the same table flush to their own endpoints.
 */
export async function peekOutboxBatch(
  db: SqlDatabase,
  limit: number = SYNC_BATCH_MAX_ITEMS,
  now: Date = new Date(),
): Promise<OutboxRow[]> {
  const capped = Math.max(1, Math.min(SYNC_BATCH_MAX_ITEMS, Math.floor(limit)));
  return db.getAllAsync<OutboxRow>(
    `SELECT client_uuid, priority, event_type, occurred_at, payload_json, sync_status, attempt_count,
            next_retry_at, created_at, last_error
     FROM local_outbox_queue
     WHERE sync_status = 'PENDING' AND (next_retry_at IS NULL OR next_retry_at <= ?)
       AND event_type IN (${placeholders(SYNC_EVENT_TYPES.length)})
     ORDER BY CASE WHEN event_type = 'ROUTE_START' THEN 0 ELSE 1 END, priority ASC, created_at ASC, rowid ASC
     LIMIT ?`,
    [now.toISOString(), ...SYNC_EVENT_TYPES, capped],
  );
}

export function toSyncItem(row: OutboxRow): SyncItem {
  return SyncItemSchema.parse({
    client_uuid: row.client_uuid,
    event_type: row.event_type,
    occurred_at: row.occurred_at,
    payload: JSON.parse(row.payload_json) as unknown,
  });
}

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");

export async function markOutboxInFlight(db: SqlDatabase, clientUuids: readonly string[]): Promise<void> {
  if (clientUuids.length === 0) return;
  await db.runAsync(
    `UPDATE local_outbox_queue SET sync_status = 'IN_FLIGHT', attempt_count = attempt_count + 1
     WHERE sync_status = 'PENDING' AND client_uuid IN (${placeholders(clientUuids.length)})`,
    [...clientUuids],
  );
}

export function calculateRetryDelayMs(attemptCount: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attemptCount - 1));
}

/** Applies per-item server results: ACCEPTED → SYNCED, retryable REJECTED → PENDING with backoff, else FAILED. */
export async function markOutboxResult(db: SqlDatabase, results: readonly SyncItemResult[], now: Date = new Date()): Promise<void> {
  for (const result of results) {
    if (result.status === "ACCEPTED") {
      await db.runAsync(
        `UPDATE local_outbox_queue SET sync_status = 'SYNCED', next_retry_at = NULL, last_error = NULL
         WHERE client_uuid = ? AND sync_status = 'IN_FLIGHT'`,
        [result.client_uuid],
      );
    } else if (result.retryable) {
      const row = await db.getFirstAsync<{ attempt_count: number }>(
        "SELECT attempt_count FROM local_outbox_queue WHERE client_uuid = ?",
        [result.client_uuid],
      );
      const retryAt = new Date(now.getTime() + calculateRetryDelayMs(row?.attempt_count ?? 1));
      await db.runAsync(
        `UPDATE local_outbox_queue SET sync_status = 'PENDING', next_retry_at = ?, last_error = ?
         WHERE client_uuid = ? AND sync_status = 'IN_FLIGHT'`,
        [retryAt.toISOString(), result.error_code, result.client_uuid],
      );
    } else {
      await db.runAsync(
        `UPDATE local_outbox_queue SET sync_status = 'FAILED', next_retry_at = NULL, last_error = ?
         WHERE client_uuid = ? AND sync_status = 'IN_FLIGHT'`,
        [result.error_code, result.client_uuid],
      );
    }
  }
}

/**
 * Puts IN_FLIGHT or FAILED rows back to PENDING with no backoff. SYNCED rows stay terminal.
 * Used when a visit was rejected only because the server had not seen ROUTE_START yet.
 */
export async function requeueOutboxItems(db: SqlDatabase, clientUuids: readonly string[]): Promise<void> {
  if (clientUuids.length === 0) return;
  await db.runAsync(
    `UPDATE local_outbox_queue
     SET sync_status = 'PENDING', next_retry_at = NULL, last_error = NULL
     WHERE sync_status IN ('IN_FLIGHT', 'FAILED') AND client_uuid IN (${placeholders(clientUuids.length)})`,
    [...clientUuids],
  );
}

/** Clears the backoff on a PENDING row so the next flush sends it immediately. */
export async function releaseOutboxBackoff(db: SqlDatabase, clientUuids: readonly string[]): Promise<void> {
  if (clientUuids.length === 0) return;
  await db.runAsync(
    `UPDATE local_outbox_queue SET next_retry_at = NULL
     WHERE sync_status = 'PENDING' AND client_uuid IN (${placeholders(clientUuids.length)})`,
    [...clientUuids],
  );
}

/** Events the server refuses with ROUTE_NOT_STARTED until that route's ROUTE_START has been applied. */
export const ROUTE_DEPENDENT_EVENTS: ReadonlySet<SyncEventType> = new Set([
  "VISIT_SUBMISSION",
  "MR_DIVERTED",
  "LEFT_WITHOUT_SUBMIT",
  "EOD_AUTO_DIVERT",
  "AD_HOC_STOP_ADDED",
  "ROUTE_ENDED",
]);

export function payloadRoutePlanId(payloadJson: string): string | null {
  try {
    const payload = JSON.parse(payloadJson) as { route_plan_id?: unknown };
    return typeof payload.route_plan_id === "string" ? payload.route_plan_id : null;
  } catch {
    return null;
  }
}

export function payloadTargetId(payloadJson: string): string | null {
  try {
    const payload = JSON.parse(payloadJson) as { route_stop_target_id?: unknown };
    return typeof payload.route_stop_target_id === "string" ? payload.route_stop_target_id : null;
  } catch {
    return null;
  }
}

/**
 * Route plans that still have a ROUTE_START the server has not accepted. A SYNCED start wins over an older
 * FAILED one. PENDING / IN_FLIGHT starts are waiting.
 */
export async function routePlansAwaitingStart(db: SqlDatabase): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ payload_json: string; sync_status: string }>(
    "SELECT payload_json, sync_status FROM local_outbox_queue WHERE event_type = 'ROUTE_START'",
    [],
  );
  const synced = new Set<string>();
  const waiting = new Set<string>();
  for (const row of rows) {
    const id = payloadRoutePlanId(row.payload_json);
    if (!id) continue;
    if (row.sync_status === "SYNCED") synced.add(id);
    else if (row.sync_status === "PENDING" || row.sync_status === "IN_FLIGHT") waiting.add(id);
  }
  for (const id of synced) waiting.delete(id);
  return waiting;
}

/**
 * Drops visit / end rows whose route start is still outstanding and is not in this batch. Those rows stay
 * PENDING. A ROUTE_START that is in the batch is kept, and its dependents travel with it — the server
 * applies the start first.
 */
export function holdDependentsUntilStart(rows: readonly OutboxRow[], awaiting: ReadonlySet<string>): OutboxRow[] {
  if (awaiting.size === 0) return [...rows];
  const startingNow = new Set<string>();
  for (const row of rows) {
    if (row.event_type !== "ROUTE_START") continue;
    const id = payloadRoutePlanId(row.payload_json);
    if (id) startingNow.add(id);
  }
  const blocked = [...awaiting].filter((id) => !startingNow.has(id));
  if (blocked.length === 0) return [...rows];
  const blockedSet = new Set(blocked);
  return rows.filter((row) => {
    if (!ROUTE_DEPENDENT_EVENTS.has(row.event_type)) return true;
    const planId = payloadRoutePlanId(row.payload_json);
    if (planId) return !blockedSet.has(planId);
    // A visit carries only a target id. Hold it while any route start is still outstanding.
    return false;
  });
}

/** Rejections that can succeed on a later send (the route start lands first; a server fault clears). */
const RETRYABLE_REJECTIONS: ReadonlySet<string> = new Set(["ROUTE_NOT_STARTED", "INTERNAL_ERROR"]);

export const isRetryableRejection = (code: string | null): boolean => code !== null && RETRYABLE_REJECTIONS.has(code);

/**
 * Stop work the server must apply before End Route: once ROUTE_ENDED lands it auto-diverts every stop still open,
 * so a visit or divert that arrives after it (or fails beside it in the same batch) is lost to EOD_AUTO_DIVERT.
 */
export const ROUTE_END_PREREQUISITES: readonly SyncEventType[] = ["AD_HOC_STOP_ADDED", "VISIT_SUBMISSION", "MR_DIVERTED"];

/** `plans`: routes with stop work still to land. `anyRoute`: an unsent row whose route this phone can no longer tell. */
export type OpenStopWork = { plans: ReadonlySet<string>; anyRoute: boolean };

/** Route-plan target id → route plan id, from the local tracker and today's cached plan. */
async function targetRouteIndex(db: SqlDatabase): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  const scope = await loadRouteScope(db);
  if (scope) for (const id of scope.targetIds) index.set(id, scope.routePlanId);
  const trackers = await db.getAllAsync<{ state_json: string }>("SELECT state_json FROM tracker_state", []);
  for (const row of trackers) {
    const tracker = trackerEntityIds(row.state_json);
    if (tracker) for (const id of tracker.ids) index.set(id, tracker.routePlanId);
  }
  return index;
}

/**
 * Routes whose End Route must wait: stop work for them is PENDING (backoff included), IN_FLIGHT, or FAILED with a
 * retryable code. A rejection that can never succeed (NOT_FOUND…) does not count, so it cannot hold End Route forever.
 */
export async function findOpenStopWork(db: SqlDatabase): Promise<OpenStopWork> {
  const rows = await db.getAllAsync<{ payload_json: string; sync_status: OutboxStatus }>(
    `SELECT payload_json, sync_status FROM local_outbox_queue
     WHERE event_type IN (${placeholders(ROUTE_END_PREREQUISITES.length)})
       AND (sync_status IN ('PENDING', 'IN_FLIGHT')
            OR (sync_status = 'FAILED' AND last_error IN (${placeholders(RETRYABLE_REJECTIONS.size)})))`,
    [...ROUTE_END_PREREQUISITES, ...RETRYABLE_REJECTIONS],
  );
  const plans = new Set<string>();
  let anyRoute = false;
  if (rows.length === 0) return { plans, anyRoute };
  const routeOf = await targetRouteIndex(db);
  for (const row of rows) {
    const targetId = payloadTargetId(row.payload_json);
    const planId = payloadRoutePlanId(row.payload_json) ?? (targetId ? routeOf.get(targetId) : undefined);
    if (planId) plans.add(planId);
    // An old FAILED row from a route that is gone stays visible in Sync Issues but never holds today's End Route.
    else if (row.sync_status !== "FAILED") anyRoute = true;
  }
  return { plans, anyRoute };
}

/** Drops ROUTE_ENDED while its route still has open stop work. It stays PENDING and goes on a later pass, alone. */
export function holdRouteEndUntilStopWork(rows: readonly OutboxRow[], open: OpenStopWork): OutboxRow[] {
  if (open.plans.size === 0 && !open.anyRoute) return [...rows];
  return rows.filter((row) => {
    if (row.event_type !== "ROUTE_ENDED") return true;
    if (open.anyRoute) return false;
    const planId = payloadRoutePlanId(row.payload_json);
    return planId === null || !open.plans.has(planId);
  });
}

/** End Route: every PENDING row of the route (its own plan id or one of its targets) is due now, not after its backoff. */
export async function releaseRouteBackoff(db: SqlDatabase, routePlanId: string, targetIds: ReadonlySet<string>): Promise<void> {
  const rows = await db.getAllAsync<{ client_uuid: string; payload_json: string }>(
    "SELECT client_uuid, payload_json FROM local_outbox_queue WHERE sync_status = 'PENDING' AND next_retry_at IS NOT NULL",
    [],
  );
  const due = rows.filter((row) => {
    if (payloadRoutePlanId(row.payload_json) === routePlanId) return true;
    const targetId = payloadTargetId(row.payload_json);
    return targetId !== null && targetIds.has(targetId);
  });
  await releaseOutboxBackoff(db, due.map((row) => row.client_uuid));
}

/** Network / transport failure: the batch never reached a verdict, so it goes back to PENDING untouched. */
export async function releaseOutboxInFlight(db: SqlDatabase, clientUuids: readonly string[], error: string): Promise<void> {
  if (clientUuids.length === 0) return;
  await db.runAsync(
    `UPDATE local_outbox_queue SET sync_status = 'PENDING', last_error = ?
     WHERE sync_status = 'IN_FLIGHT' AND client_uuid IN (${placeholders(clientUuids.length)})`,
    [error.slice(0, LAST_ERROR_MAX), ...clientUuids],
  );
}

/** On launch: rows left IN_FLIGHT by a crash or kill are resent (the server dedupes on client_uuid). */
export async function recoverInFlightOutboxItems(db: SqlDatabase): Promise<number> {
  const { changes } = await db.runAsync(
    "UPDATE local_outbox_queue SET sync_status = 'PENDING' WHERE sync_status = 'IN_FLIGHT'",
    [],
  );
  return changes;
}

/** Rows not yet accepted by the server (PENDING + IN_FLIGHT). */
export async function getPendingOutboxCount(db: SqlDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(
    "SELECT count(*) AS n FROM local_outbox_queue WHERE sync_status IN ('PENDING', 'IN_FLIGHT')",
    [],
  );
  return row?.n ?? 0;
}

/** Background GPS telemetry. Everything else in the outbox is a business record the MR created (visit, divert, consent…). */
export const GPS_TELEMETRY_EVENTS: readonly SyncEventType[] = ["LOCATION_PING", "LOCATION_HEARTBEAT"];

/** `pending` counts every unsent row; `pendingGps` is the GPS telemetry share of it. */
export type OutboxCounts = { pending: number; pendingGps: number; failed: number; failedCode: string | null };

export type RouteScope = {
  routePlanId: string;
  targetIds: ReadonlySet<string>;
  /** Today's plan has no start, no end, and every target is still PLANNED (a fresh seed). */
  freshUnstarted: boolean;
  /** The phone still holds an older tracker for this plan id, but the server stops no longer overlap it. */
  wipedLocalRoute: boolean;
};

function trackerEntityIds(stateJson: string): { routePlanId: string; ids: Set<string> } | null {
  try {
    const state = JSON.parse(stateJson) as { routePlanId?: unknown; stops?: unknown };
    if (typeof state.routePlanId !== "string" || !Array.isArray(state.stops)) return null;
    const ids = new Set<string>();
    for (const stop of state.stops) {
      if (typeof stop !== "object" || stop === null || !Array.isArray((stop as { entities?: unknown }).entities)) continue;
      for (const entity of (stop as { entities: unknown[] }).entities) {
        const id = typeof entity === "object" && entity !== null ? (entity as { entityId?: unknown }).entityId : null;
        if (typeof id === "string") ids.add(id);
      }
    }
    return { routePlanId: state.routePlanId, ids };
  } catch {
    return null;
  }
}

/** Today's published workday from the morning cache, plus whether the local tracker is a wiped generation of it. */
export async function loadRouteScope(db: SqlDatabase): Promise<RouteScope | null> {
  const cached = await db.getFirstAsync<{ payload_json: string }>(
    "SELECT payload_json FROM cached_morning_prefetch ORDER BY fetched_at DESC LIMIT 1",
    [],
  );
  if (!cached) return null;
  let payload: { ist_date?: unknown; route_plans?: unknown };
  try {
    payload = JSON.parse(cached.payload_json) as { ist_date?: unknown; route_plans?: unknown };
  } catch {
    return null;
  }
  if (typeof payload.ist_date !== "string" || !Array.isArray(payload.route_plans)) return null;
  const plan = payload.route_plans.find((candidate) => {
    if (typeof candidate !== "object" || candidate === null) return false;
    const row = candidate as { plan_date?: unknown; status?: unknown; day_type?: unknown };
    return row.plan_date === payload.ist_date && row.status === "PUBLISHED" && row.day_type === "WORKDAY";
  }) as { id?: unknown; route_started_at?: unknown; route_ended_at?: unknown; stops?: unknown } | undefined;
  if (!plan || typeof plan.id !== "string") return null;

  const targetIds = new Set<string>();
  let allPlanned = true;
  const stops = Array.isArray(plan.stops) ? plan.stops : [];
  for (const stop of stops) {
    if (typeof stop !== "object" || stop === null || !Array.isArray((stop as { targets?: unknown }).targets)) continue;
    for (const target of (stop as { targets: unknown[] }).targets) {
      if (typeof target !== "object" || target === null) continue;
      const id = (target as { id?: unknown }).id;
      const status = (target as { status?: unknown }).status;
      if (typeof id === "string") targetIds.add(id);
      if (status !== "PLANNED") allPlanned = false;
    }
  }

  const trackerRow = await db.getFirstAsync<{ state_json: string }>("SELECT state_json FROM tracker_state LIMIT 1", []);
  const tracker = trackerRow ? trackerEntityIds(trackerRow.state_json) : null;
  const overlap = tracker ? [...tracker.ids].some((id) => targetIds.has(id)) : false;
  const wipedLocalRoute =
    plan.route_started_at == null &&
    plan.route_ended_at == null &&
    allPlanned &&
    tracker !== null &&
    tracker.routePlanId === plan.id &&
    tracker.ids.size > 0 &&
    !overlap;

  const freshUnstarted = plan.route_started_at == null && plan.route_ended_at == null && allPlanned;
  return { routePlanId: plan.id, targetIds, freshUnstarted, wipedLocalRoute };
}

/**
 * A failed row from a route the server no longer has: a different plan id, a target that is not on today's
 * plan, or an End Route left behind after a re-seed replaced every stop. Current targets stay visible so a
 * real ROUTE_NOT_STARTED is not hidden.
 */
const RESEED_LEFTOVERS: ReadonlySet<string> = new Set(["ROUTE_ENDED", "AD_HOC_STOP_ADDED", "LOCATION_PING", "LOCATION_HEARTBEAT"]);

export function isStaleFailedRow(
  row: { event_type: string; payload_json: string },
  scope: RouteScope | null,
): boolean {
  if (!scope) return false;
  const routeId = payloadRoutePlanId(row.payload_json);
  const targetId = payloadTargetId(row.payload_json);
  if (routeId && routeId !== scope.routePlanId) return true;
  if (targetId && scope.targetIds.size > 0 && !scope.targetIds.has(targetId)) return true;
  // A visit for a doctor or chemist still on today's plan is a live failure, even after a re-seed.
  if (targetId && scope.targetIds.has(targetId)) return false;
  if (row.event_type === "ROUTE_START") return false;
  if (scope.freshUnstarted && RESEED_LEFTOVERS.has(row.event_type) && (routeId === scope.routePlanId || routeId === null)) return true;
  if (!scope.wipedLocalRoute) return false;
  return routeId === scope.routePlanId || routeId === null;
}

/**
 * Pending rows plus rejected rows that still belong to today's route. A VALIDATION_FAILED item is FAILED, so it
 * drops out of the pending count and the header would otherwise say Synced. `failedCode` is the newest
 * rejection that is still about the current plan. Failures for a deleted or re-seeded plan are not counted.
 */
export async function getOutboxCounts(db: SqlDatabase): Promise<OutboxCounts> {
  const pendingRow = await db.getFirstAsync<{ pending: number | null; pending_gps: number | null }>(
    `SELECT SUM(CASE WHEN sync_status IN ('PENDING', 'IN_FLIGHT') THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN sync_status IN ('PENDING', 'IN_FLIGHT') AND event_type IN (${placeholders(GPS_TELEMETRY_EVENTS.length)})
                     THEN 1 ELSE 0 END) AS pending_gps
     FROM local_outbox_queue`,
    [...GPS_TELEMETRY_EVENTS],
  );
  const pending = Number(pendingRow?.pending ?? 0);
  const pendingGps = Number(pendingRow?.pending_gps ?? 0);
  const failedRows = await db.getAllAsync<{ event_type: string; payload_json: string; last_error: string | null; created_at: string }>(
    `SELECT event_type, payload_json, last_error, created_at
     FROM local_outbox_queue WHERE sync_status = 'FAILED' ORDER BY created_at DESC`,
    [],
  );
  if (failedRows.length === 0) return { pending, pendingGps, failed: 0, failedCode: null };
  const scope = await loadRouteScope(db);
  const visible = failedRows.filter((row) => !isStaleFailedRow(row, scope));
  return { pending, pendingGps, failed: visible.length, failedCode: visible[0]?.last_error ?? null };
}

/** FAILED rows the server rejected with ROUTE_NOT_STARTED that still belong to today's route. */
export async function listRouteNotStartedFailures(db: SqlDatabase): Promise<string[]> {
  const scope = await loadRouteScope(db);
  const rows = await db.getAllAsync<{ client_uuid: string; event_type: string; payload_json: string }>(
    `SELECT client_uuid, event_type, payload_json FROM local_outbox_queue
     WHERE sync_status = 'FAILED' AND last_error = 'ROUTE_NOT_STARTED'`,
    [],
  );
  return rows.filter((row) => !isStaleFailedRow(row, scope)).map((row) => row.client_uuid);
}

/** Randomized 1–5 s delay before flushing after a reconnect, to spread a fleet-wide reconnect herd. */
export function calculateSyncJitterMs(random: () => number = Math.random): number {
  const r = Math.min(Math.max(random(), 0), 1);
  return Math.round(SYNC_JITTER_MIN_MS + r * (SYNC_JITTER_MAX_MS - SYNC_JITTER_MIN_MS));
}
