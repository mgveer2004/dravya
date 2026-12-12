import { CreateChemistRequestSchema, CreateDoctorRequestSchema, type CreateChemistRequest, type CreateDoctorRequest } from "@dravya/shared";
import { z } from "zod";
import { calculateRetryDelayMs, type OutboxStatus } from "./outbox";
import type { SqlDatabase } from "./sql";

/**
 * Offline Add Doctor / Add Chemist submissions (Option 4A). They live in the same encrypted, append-only
 * local_outbox_queue as the sync events (same immutability and terminal-status triggers) but are never part of
 * POST /api/sync/batch: the entity flusher replays them one by one to POST /api/doctors and POST /api/chemists, and the
 * row's client_uuid is the request's client_uuid, so a replay returns the entity the first attempt created.
 */

export const ENTITY_OUTBOX_EVENT_TYPES = ["CREATE_DOCTOR", "CREATE_CHEMIST"] as const;
export type EntityOutboxEventType = (typeof ENTITY_OUTBOX_EVENT_TYPES)[number];
/** Below visit submissions (1); the column only orders rows, the batch flusher never selects these. */
export const ENTITY_OUTBOX_PRIORITY = 2;
/** Rejected submissions stay visible (with the reason) in the local Directory for this long. */
export const FAILED_PREVIEW_DAYS = 7;
const LAST_ERROR_MAX = 200;

/**
 * Captured at submit time so the pending preview reads like a real Directory row: territory labels, and the facility
 * point (a joined Main Gate hospital's shared pin is not part of the request).
 */
export const EntityPreviewSchema = z.strictObject({
  micro_area_name: z.string().max(120).nullable(),
  area_id: z.uuid().nullable(),
  area_code: z.string().max(40).nullable(),
  area_name: z.string().max(120).nullable(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
export type EntityPreview = z.output<typeof EntityPreviewSchema>;

/**
 * Consent rows are written to the outbox once the server id exists; the person must have agreed to processing.
 * `whatsapp_medical_updates` is only on rows queued by older builds that still asked it.
 */
const ConsentSchema = z.strictObject({ data_processing: z.literal(true), whatsapp_medical_updates: z.boolean().optional() });
export type QueuedConsent = z.output<typeof ConsentSchema>;

export const QueuedDoctorPayloadSchema = z.strictObject({ request: CreateDoctorRequestSchema, consent: ConsentSchema, preview: EntityPreviewSchema });
export const QueuedChemistPayloadSchema = z.strictObject({ request: CreateChemistRequestSchema, consent: ConsentSchema, preview: EntityPreviewSchema });

export type QueuedEntity =
  | { kind: "doctor"; request: CreateDoctorRequest & { client_uuid: string }; consent: QueuedConsent; preview: EntityPreview }
  | { kind: "chemist"; request: CreateChemistRequest & { client_uuid: string }; consent: QueuedConsent; preview: EntityPreview };

export type EntityOutboxRow = {
  client_uuid: string;
  event_type: EntityOutboxEventType;
  payload_json: string;
  sync_status: OutboxStatus;
  attempt_count: number;
  next_retry_at: string | null;
  created_at: string;
  last_error: string | null;
};

const eventTypeOf = (kind: QueuedEntity["kind"]): EntityOutboxEventType => (kind === "doctor" ? "CREATE_DOCTOR" : "CREATE_CHEMIST");

/** Parses a stored row back into a typed submission; throws when it no longer satisfies the shared contract. */
export function parseEntityRow(row: Pick<EntityOutboxRow, "client_uuid" | "event_type" | "payload_json">): QueuedEntity {
  const raw = JSON.parse(row.payload_json) as unknown;
  const entity: QueuedEntity =
    row.event_type === "CREATE_DOCTOR"
      ? { kind: "doctor", ...(QueuedDoctorPayloadSchema.parse(raw) as Omit<Extract<QueuedEntity, { kind: "doctor" }>, "kind">) }
      : { kind: "chemist", ...(QueuedChemistPayloadSchema.parse(raw) as Omit<Extract<QueuedEntity, { kind: "chemist" }>, "kind">) };
  if (entity.request.client_uuid !== row.client_uuid) throw new Error("client_uuid mismatch");
  return entity;
}

/**
 * Validates and appends a submission. Idempotent on client_uuid: enqueueing the same submission twice (double tap, or
 * an online attempt that fell back after a timeout) keeps the first row. Resolves true when a new row was written.
 */
export async function enqueueEntitySubmission(db: SqlDatabase, entity: QueuedEntity, now: Date = new Date()): Promise<boolean> {
  const payload =
    entity.kind === "doctor"
      ? QueuedDoctorPayloadSchema.parse({ request: entity.request, consent: entity.consent, preview: entity.preview })
      : QueuedChemistPayloadSchema.parse({ request: entity.request, consent: entity.consent, preview: entity.preview });
  const clientUuid = z.uuid().parse(entity.request.client_uuid);
  const stamp = now.toISOString();
  const { changes } = await db.runAsync(
    `INSERT INTO local_outbox_queue (client_uuid, priority, event_type, occurred_at, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (client_uuid) DO NOTHING`,
    [clientUuid, ENTITY_OUTBOX_PRIORITY, eventTypeOf(entity.kind), stamp, JSON.stringify(payload), stamp],
  );
  return changes > 0;
}

const SELECT_COLUMNS = "client_uuid, event_type, payload_json, sync_status, attempt_count, next_retry_at, created_at, last_error";
const ENTITY_TYPES_SQL = "event_type IN ('CREATE_DOCTOR', 'CREATE_CHEMIST')";

/** Due PENDING submissions, oldest first (an MR's earlier doctor may be the link target of a later chemist). */
export async function peekDueEntitySubmissions(db: SqlDatabase, now: Date = new Date(), limit = 10): Promise<EntityOutboxRow[]> {
  return db.getAllAsync<EntityOutboxRow>(
    `SELECT ${SELECT_COLUMNS} FROM local_outbox_queue
     WHERE ${ENTITY_TYPES_SQL} AND sync_status = 'PENDING' AND (next_retry_at IS NULL OR next_retry_at <= ?)
     ORDER BY created_at ASC, rowid ASC
     LIMIT ?`,
    [now.toISOString(), Math.max(1, Math.floor(limit))],
  );
}

/**
 * Submissions the Directory shows as local previews: everything not yet accepted, plus rejected ones from the last
 * FAILED_PREVIEW_DAYS (so the MR sees why and can add it again).
 */
export async function listEntityPreviewRows(db: SqlDatabase, now: Date = new Date()): Promise<EntityOutboxRow[]> {
  const failedSince = new Date(now.getTime() - FAILED_PREVIEW_DAYS * 86_400_000).toISOString();
  return db.getAllAsync<EntityOutboxRow>(
    `SELECT ${SELECT_COLUMNS} FROM local_outbox_queue
     WHERE ${ENTITY_TYPES_SQL}
       AND (sync_status IN ('PENDING', 'IN_FLIGHT') OR (sync_status = 'FAILED' AND created_at >= ?))
     ORDER BY created_at ASC, rowid ASC`,
    [failedSince],
  );
}

/** Claims one row for sending. False when another flush already took it. */
export async function claimEntitySubmission(db: SqlDatabase, clientUuid: string): Promise<boolean> {
  const { changes } = await db.runAsync(
    `UPDATE local_outbox_queue SET sync_status = 'IN_FLIGHT', attempt_count = attempt_count + 1
     WHERE client_uuid = ? AND ${ENTITY_TYPES_SQL} AND sync_status = 'PENDING'`,
    [clientUuid],
  );
  return changes > 0;
}

export async function markEntitySynced(db: SqlDatabase, clientUuid: string): Promise<void> {
  await db.runAsync(
    "UPDATE local_outbox_queue SET sync_status = 'SYNCED', next_retry_at = NULL, last_error = NULL WHERE client_uuid = ? AND sync_status = 'IN_FLIGHT'",
    [clientUuid],
  );
}

/** Terminal: the server refused the submission (4xx); `code` is its machine-readable error code. */
export async function markEntityFailed(db: SqlDatabase, clientUuid: string, code: string): Promise<void> {
  await db.runAsync(
    "UPDATE local_outbox_queue SET sync_status = 'FAILED', next_retry_at = NULL, last_error = ? WHERE client_uuid = ? AND sync_status = 'IN_FLIGHT'",
    [code.slice(0, LAST_ERROR_MAX), clientUuid],
  );
}

/** Retryable (5xx, 429): back to PENDING with the same exponential backoff as the sync outbox. */
export async function retryEntityLater(db: SqlDatabase, clientUuid: string, code: string, now: Date = new Date()): Promise<void> {
  const row = await db.getFirstAsync<{ attempt_count: number }>("SELECT attempt_count FROM local_outbox_queue WHERE client_uuid = ?", [clientUuid]);
  const retryAt = new Date(now.getTime() + calculateRetryDelayMs(row?.attempt_count ?? 1));
  await db.runAsync(
    "UPDATE local_outbox_queue SET sync_status = 'PENDING', next_retry_at = ?, last_error = ? WHERE client_uuid = ? AND sync_status = 'IN_FLIGHT'",
    [retryAt.toISOString(), code.slice(0, LAST_ERROR_MAX), clientUuid],
  );
}

/** No verdict (offline, timeout, aborted): straight back to PENDING, due immediately on the next flush. */
export async function releaseEntitySubmission(db: SqlDatabase, clientUuid: string, reason: string): Promise<void> {
  await db.runAsync(
    "UPDATE local_outbox_queue SET sync_status = 'PENDING', last_error = ? WHERE client_uuid = ? AND sync_status = 'IN_FLIGHT'",
    [reason.slice(0, LAST_ERROR_MAX), clientUuid],
  );
}

export async function countPendingEntitySubmissions(db: SqlDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT count(*) AS n FROM local_outbox_queue WHERE ${ENTITY_TYPES_SQL} AND sync_status IN ('PENDING', 'IN_FLIGHT')`,
    [],
  );
  return row?.n ?? 0;
}
