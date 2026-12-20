import { SYNC_BATCH_MAX_ITEMS, type SyncBatchResponse, type SyncItem, type SyncItemResult } from "@dravya/shared";
import { AccountSuspendedError, ApiError, NetworkError, SessionExpiredError } from "../api/errors";
import type { SqlDatabase } from "../storage/sql";
import {
  calculateSyncJitterMs,
  findOpenStopWork,
  getOutboxCounts,
  holdDependentsUntilStart,
  holdRouteEndUntilStopWork,
  markOutboxInFlight,
  markOutboxResult,
  peekOutboxBatch,
  releaseOutboxInFlight,
  requeueOutboxItems,
  routePlansAwaitingStart,
  toSyncItem,
  type OutboxClock,
  type OutboxCounts,
} from "../storage/outbox";
import type { EntityFlushResult } from "./entity-flusher";
import { ensureRouteStartQueued, prepareRouteStartFlush, readActiveRouteStart } from "./route-start-recovery";

export type FlushStopReason = "DRAINED" | "ABORTED" | "NETWORK" | "AUTH" | "SERVER" | "BATCH_LIMIT";
export type FlushResult = { sent: number; accepted: number; rejected: number; stopReason: FlushStopReason; entitiesSynced?: number };

export type OutboxFlusherDeps = {
  getDb: () => Promise<SqlDatabase>;
  postBatch: (items: SyncItem[], signal: AbortSignal) => Promise<SyncBatchResponse>;
  /**
   * Queued Add Doctor / Add Chemist submissions, replayed to their own endpoints before the sync batch drains (their
   * DPDP consent rows are sync items written once the entity exists, so they go out in the same cycle).
   */
  flushEntities?: (db: SqlDatabase, signal: AbortSignal) => Promise<EntityFlushResult>;
  random?: () => number;
  now?: () => Date;
  /** Upper bound on batches per flush so one flush never monopolizes the JS thread. */
  maxBatchesPerFlush?: number;
  /** Required to enqueue a recovery ROUTE_START. Production passes expo-crypto. */
  newUuid?: () => string;
  onPendingCountChanged?: (pending: number) => void;
  /** Pending and rejected counts together, so a VALIDATION_FAILED row can leave the "Synced" pill. */
  onOutboxCountsChanged?: (counts: OutboxCounts) => void;
  /** `running` is true only while a flush is in progress; `stopReason` is how the finished one ended. */
  onSyncActivityChanged?: (activity: SyncActivity) => void;
};

export type SyncActivity = { running: true } | { running: false; stopReason: FlushStopReason };

/**
 * Drains local_outbox_queue to POST /api/sync/batch in priority order (1 → 4, oldest first), at most
 * SYNC_BATCH_MAX_ITEMS per request. Single-flight: overlapping flush requests join the running one.
 */
export class OutboxFlusher {
  private readonly deps: OutboxFlusherDeps;
  private running: Promise<FlushResult> | null = null;
  private controller: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: OutboxFlusherDeps) {
    this.deps = deps;
  }

  flushNow(): Promise<FlushResult> {
    if (!this.running) {
      this.deps.onSyncActivityChanged?.({ running: true });
      this.running = this.flush().then(
        (result) => {
          this.running = null;
          this.deps.onSyncActivityChanged?.({ running: false, stopReason: result.stopReason });
          return result;
        },
        (err: unknown) => {
          this.running = null;
          this.deps.onSyncActivityChanged?.({ running: false, stopReason: "SERVER" });
          throw err;
        },
      );
    }
    return this.running;
  }

  /** After connectivity returns: wait a random 1–5 s, then flush. Returns the chosen delay. */
  scheduleReconnectFlush(): number {
    const delay = calculateSyncJitterMs(this.deps.random);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.flushNow().catch(() => undefined);
    }, delay);
    return delay;
  }

  /** Cancels a scheduled flush and aborts the in-flight request (kill-switch, sign-out). */
  abort(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.controller?.abort();
  }

  private async publishCount(db: SqlDatabase) {
    if (!this.deps.onPendingCountChanged && !this.deps.onOutboxCountsChanged) return;
    try {
      const counts = await getOutboxCounts(db);
      this.deps.onPendingCountChanged?.(counts.pending);
      this.deps.onOutboxCountsChanged?.(counts);
    } catch {
      // The database may have been wiped mid-flush.
    }
  }

  private async flush(): Promise<FlushResult> {
    const controller = new AbortController();
    this.controller = controller;
    const now = this.deps.now ?? (() => new Date());
    const maxBatches = this.deps.maxBatchesPerFlush ?? 10;
    const clock: OutboxClock = { newUuid: this.deps.newUuid ?? fallbackUuid, now };
    const result: FlushResult = { sent: 0, accepted: 0, rejected: 0, stopReason: "DRAINED" };

    let db: SqlDatabase;
    try {
      db = await this.deps.getDb();
    } catch {
      return { ...result, stopReason: "ABORTED" };
    }

    try {
      if (this.deps.flushEntities) {
        let entities: EntityFlushResult;
        try {
          entities = await this.deps.flushEntities(db, controller.signal);
        } catch {
          entities = { sent: 0, synced: 0, failed: 0, stopReason: "SERVER" };
        }
        result.entitiesSynced = entities.synced;
        if (entities.stopReason === "AUTH" || entities.stopReason === "NETWORK" || entities.stopReason === "ABORTED") {
          return { ...result, stopReason: entities.stopReason };
        }
      }

      await prepareRouteStartFlush(db, clock).catch(() => undefined);

      for (let batch = 0; ; batch += 1) {
        if (controller.signal.aborted) return { ...result, stopReason: "ABORTED" };
        if (batch >= maxBatches) return { ...result, stopReason: "BATCH_LIMIT" };

        const peeked = await peekOutboxBatch(db, SYNC_BATCH_MAX_ITEMS, now());
        if (peeked.length === 0) return result;
        const startReady = holdDependentsUntilStart(peeked, await routePlansAwaitingStart(db));
        const rows = startReady.some((row) => row.event_type === "ROUTE_ENDED")
          ? holdRouteEndUntilStopWork(startReady, await findOpenStopWork(db))
          : startReady;
        // A held End Route goes on the next pass, as soon as the stop work in this batch has settled.
        const routeEndHeld = rows.length < startReady.length;
        // Dependents are waiting for a ROUTE_START that is not due yet, or End Route is waiting on stop work. Leave them PENDING.
        if (rows.length === 0) return result;

        const uuids = rows.map((r) => r.client_uuid);
        await markOutboxInFlight(db, uuids);

        // A row that no longer satisfies the shared contract can never be accepted: fail it locally.
        const items: SyncItem[] = [];
        const localRejects: SyncItemResult[] = [];
        for (const row of rows) {
          try {
            items.push(toSyncItem(row));
          } catch {
            localRejects.push({ client_uuid: row.client_uuid, status: "REJECTED", error_code: "VALIDATION_FAILED", retryable: false });
          }
        }
        if (localRejects.length > 0) {
          await markOutboxResult(db, localRejects, now());
          result.rejected += localRejects.length;
        }
        if (items.length === 0) continue;

        let response: SyncBatchResponse;
        try {
          response = await this.deps.postBatch(items, controller.signal);
        } catch (err) {
          const sentUuids = items.map((i) => i.client_uuid);
          if (err instanceof AccountSuspendedError) return { ...result, stopReason: "AUTH" };
          await releaseOutboxInFlight(db, sentUuids, err instanceof Error ? err.name : "UNKNOWN").catch(() => undefined);
          if (controller.signal.aborted) return { ...result, stopReason: "ABORTED" };
          if (err instanceof SessionExpiredError) return { ...result, stopReason: "AUTH" };
          if (err instanceof NetworkError) return { ...result, stopReason: "NETWORK" };
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return { ...result, stopReason: "AUTH" };
          return { ...result, stopReason: "SERVER" };
        }

        result.sent += items.length;
        const sent = new Set(items.map((i) => i.client_uuid));
        const known = response.results.filter((r) => sent.has(r.client_uuid));
        const healable = known.filter((r) => r.status === "REJECTED" && r.error_code === "ROUTE_NOT_STARTED");
        const settled = known.filter((r) => !(r.status === "REJECTED" && r.error_code === "ROUTE_NOT_STARTED"));
        await markOutboxResult(db, settled, now());
        result.accepted += settled.filter((r) => r.status === "ACCEPTED").length;
        result.rejected += settled.filter((r) => r.status === "REJECTED").length;

        const answered = new Set(known.map((r) => r.client_uuid));
        const unanswered = [...sent].filter((uuid) => !answered.has(uuid));
        await releaseOutboxInFlight(db, unanswered, "NO_RESULT");

        if (healable.length > 0) {
          // ensureRouteStartQueued enqueues at most ROUTE_START_RECOVERY_CAP extra starts per route.
          // After that it returns false and these rows stay FAILED instead of looping.
          const active = await readActiveRouteStart(db);
          const ready = active ? await ensureRouteStartQueued(db, active, clock, true) : false;
          if (ready) {
            // Still IN_FLIGHT: put them back and send them behind the start on the next pass.
            await requeueOutboxItems(db, healable.map((r) => r.client_uuid));
            continue;
          }
          await markOutboxResult(
            db,
            healable.map((r) => ({ ...r, retryable: false })),
            now(),
          );
          result.rejected += healable.length;
        }

        if (rows.length < SYNC_BATCH_MAX_ITEMS && !routeEndHeld) return result;
      }
    } finally {
      if (this.controller === controller) this.controller = null;
      await this.publishCount(db);
    }
  }
}

function fallbackUuid(): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
  throw new Error("OutboxFlusher requires newUuid to queue ROUTE_START");
}
