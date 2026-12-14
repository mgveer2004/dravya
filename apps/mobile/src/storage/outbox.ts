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

/**
 * Step 4.5 keys the server lifts off a VISIT_SUBMISSION before the strict sync schema runs.
 * They travel beside the validated payload and are merged into `payload_json` at insert time.
 */
export const VISIT_EXECUTION_KEYS = ["doctorVisitExecution", "chemistAuditExecution", "didNotMeetDetails"] as const;
export type VisitExecutionKey = (typeof VISIT_EXECUTION_KEYS)[number];
export type VisitExecutionAttachment = Partial<Record<VisitExecutionKey, unknown>>;

export type EnqueueableItem<T extends SyncEventType = SyncEventType> = NewOutboxItem<T> & {
  execution?: VisitExecutionAttachment;
};

function definedExecution(execution: VisitExecutionAttachment | undefined): Record<string, unknown> {
  if (!execution) return {};
  const stored: Record<string, unknown> = {};
  for (const key of VISIT_EXECUTION_KEYS) {
    const value = execution[key];
    if (value !== undefined) stored[key] = value;
  }
  return stored;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function splitExecution(payload: Record<string, unknown>): { base: Record<string, unknown>; execution: Record<string, unknown> } {
  const base: Record<string, unknown> = {};
  const execution: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if ((VISIT_EXECUTION_KEYS as readonly string[]).includes(key)) execution[key] = value;
    else base[key] = value;
  }
  return { base, execution };
}

export type OutboxClock = { newUuid: () => string; now?: () => Date };

/**
 * Validates the item against the shared sync contract and appends it. Priority comes from SYNC_EVENT_PRIORITY in
 * @dravya/shared (1 = visit submissions … 4 = GPS pings), never from the caller.
 */
export async function enqueueOutboxItem<T extends SyncEventType>(
  db: SqlDatabase,
  item: EnqueueableItem<T>,
  clock: OutboxClock,
): Promise<string> {
  const clientUuid = clock.newUuid();
  const parsed = SyncItemSchema.parse({
    client_uuid: clientUuid,
    event_type: item.event_type,
    occurred_at: item.occurred_at,
    payload: item.payload,
  });
  const execution = definedExecution(item.execution);
  const storedPayload = Object.keys(execution).length === 0 ? parsed.payload : { ...parsed.payload, ...execution };
  const now = (clock.now ?? (() => new Date()))();
  await db.runAsync(
    `INSERT INTO local_outbox_queue (client_uuid, priority, event_type, occurred_at, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      parsed.client_uuid,
      SYNC_EVENT_PRIORITY[parsed.event_type],
      parsed.event_type,
      parsed.occurred_at,
      JSON.stringify(storedPayload),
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
     ORDER BY priority ASC, created_at ASC, rowid ASC
     LIMIT ?`,
    [now.toISOString(), ...SYNC_EVENT_TYPES, capped],
  );
}

export function toSyncItem(row: OutboxRow): SyncItem {
  const raw = JSON.parse(row.payload_json) as unknown;
  const payload = isRecord(raw) ? raw : {};
  const { base, execution } = row.event_type === "VISIT_SUBMISSION" ? splitExecution(payload) : { base: payload, execution: {} };
  const parsed = SyncItemSchema.parse({
    client_uuid: row.client_uuid,
    event_type: row.event_type,
    occurred_at: row.occurred_at,
    payload: base,
  });
  if (Object.keys(execution).length === 0) return parsed;
  // The strict sync item type predates these keys. They stay on the object the flusher sends; the server lifts them off.
  return { ...parsed, payload: { ...parsed.payload, ...execution } } as SyncItem;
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

/** Randomized 1–5 s delay before flushing after a reconnect, to spread a fleet-wide reconnect herd. */
export function calculateSyncJitterMs(random: () => number = Math.random): number {
  const r = Math.min(Math.max(random(), 0), 1);
  return Math.round(SYNC_JITTER_MIN_MS + r * (SYNC_JITTER_MAX_MS - SYNC_JITTER_MIN_MS));
}
