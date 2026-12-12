import type { CreateChemistRequest, CreateDoctorRequest } from "@dravya/shared";
import { AccountSuspendedError, ApiError, NetworkError, SessionExpiredError } from "../api/errors";
import {
  claimEntitySubmission,
  markEntityFailed,
  markEntitySynced,
  parseEntityRow,
  peekDueEntitySubmissions,
  releaseEntitySubmission,
  retryEntityLater,
  type QueuedConsent,
} from "../storage/entity-outbox";
import type { SqlDatabase } from "../storage/sql";

/**
 * Replays queued Add Doctor / Add Chemist submissions to POST /api/doctors and POST /api/chemists, oldest first, one
 * request at a time (never through POST /api/sync/batch). It runs inside the OutboxFlusher cycle, so it inherits the
 * 1–5 s reconnect jitter and the single-flight guard. The server dedupes on client_uuid: a replay after a lost response
 * gets back the entity the first attempt created.
 */

export type EntityFlushStopReason = "DRAINED" | "ABORTED" | "NETWORK" | "AUTH" | "SERVER";
export type EntityFlushResult = { sent: number; synced: number; failed: number; stopReason: EntityFlushStopReason };

export type EntityFlushDeps = {
  createDoctor: (body: CreateDoctorRequest, signal: AbortSignal) => Promise<{ id: string }>;
  createChemist: (body: CreateChemistRequest, signal: AbortSignal) => Promise<{ id: string }>;
  /** Appends the CONSENT_RECORD sync items for the created entity (same transaction as marking the row SYNCED). */
  queueConsent: (db: SqlDatabase, target: { kind: "doctor" | "chemist"; id: string }, consent: QueuedConsent) => Promise<void>;
  /** At least one submission was accepted: refresh the Directory. */
  onSynced?: () => void;
  now?: () => Date;
};

/** Rows examined per flush; anything left waits for the next cycle. */
const MAX_ROWS_PER_FLUSH = 20;

/** 4xx the server will answer the same way forever (validation, duplicates, scope). 401 / 408 / 429 are not final. */
export const isFinalRejection = (err: unknown): err is ApiError =>
  err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 408 && err.status !== 429;

async function inTransaction(db: SqlDatabase, work: () => Promise<void>): Promise<void> {
  await db.execAsync("BEGIN IMMEDIATE");
  try {
    await work();
    await db.execAsync("COMMIT");
  } catch (err) {
    await db.execAsync("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

export async function flushEntityOutbox(db: SqlDatabase, deps: EntityFlushDeps, signal: AbortSignal): Promise<EntityFlushResult> {
  const now = deps.now ?? (() => new Date());
  const result: EntityFlushResult = { sent: 0, synced: 0, failed: 0, stopReason: "DRAINED" };
  const stop = (stopReason: EntityFlushStopReason) => {
    if (result.synced > 0) deps.onSynced?.();
    return { ...result, stopReason };
  };

  const rows = await peekDueEntitySubmissions(db, now(), MAX_ROWS_PER_FLUSH);
  for (const row of rows) {
    if (signal.aborted) return stop("ABORTED");
    if (!(await claimEntitySubmission(db, row.client_uuid))) continue;

    let entity;
    try {
      entity = parseEntityRow(row);
    } catch {
      // A row that no longer satisfies the shared contract can never be accepted.
      await markEntityFailed(db, row.client_uuid, "VALIDATION_FAILED");
      result.failed += 1;
      continue;
    }

    try {
      result.sent += 1;
      const created = entity.kind === "doctor" ? await deps.createDoctor(entity.request, signal) : await deps.createChemist(entity.request, signal);
      await inTransaction(db, async () => {
        await deps.queueConsent(db, { kind: entity.kind, id: created.id }, entity.consent);
        await markEntitySynced(db, row.client_uuid);
      });
      result.synced += 1;
    } catch (err) {
      if (err instanceof AccountSuspendedError) return { ...result, stopReason: "AUTH" };
      if (isFinalRejection(err)) {
        await markEntityFailed(db, row.client_uuid, err.code);
        result.failed += 1;
        continue;
      }
      if (err instanceof NetworkError || signal.aborted) {
        await releaseEntitySubmission(db, row.client_uuid, err instanceof Error ? err.name : "UNKNOWN").catch(() => undefined);
        return stop(signal.aborted ? "ABORTED" : "NETWORK");
      }
      if (err instanceof SessionExpiredError || (err instanceof ApiError && err.status === 401)) {
        await releaseEntitySubmission(db, row.client_uuid, "AUTH").catch(() => undefined);
        return stop("AUTH");
      }
      // 5xx, 408, 429, an unexpected response shape: try again later with backoff, and stop hammering for now.
      await retryEntityLater(db, row.client_uuid, err instanceof ApiError ? err.code : err instanceof Error ? err.name : "UNKNOWN", now()).catch(() => undefined);
      return stop("SERVER");
    }
  }
  return stop("DRAINED");
}
