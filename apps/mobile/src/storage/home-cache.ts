import type { z } from "zod";
import {
  AsmHomeSourceSchema,
  MorningPrefetchPayloadSchema,
  MrKpiSnapshotSchema,
  NotificationsSnapshotSchema,
  TerritorySnapshotSchema,
  type MorningPrefetchPayload,
} from "../api/read-models";
import type { SqlDatabase } from "./sql";

/**
 * Encrypted read caches (SQLCipher, migration v2). Both tables are rebuildable mirrors of server state: every write
 * is a validated upsert, every read re-validates and treats a row that no longer matches its schema as a cache miss.
 */

/* -------------------------------------------------------------------------- */
/* cached_morning_prefetch                                                    */
/* -------------------------------------------------------------------------- */

export type CachedMorningPrefetch = { istDate: string; fetchedAt: string; payload: MorningPrefetchPayload };

/** Atomically replaces the (user, IST day) bundle, then prunes older days so the cache never grows. */
export async function saveMorningPrefetch(
  db: SqlDatabase,
  userId: string,
  payload: MorningPrefetchPayload,
  now: Date = new Date(),
): Promise<void> {
  const valid = MorningPrefetchPayloadSchema.parse(payload);
  await db.runAsync(
    `INSERT INTO cached_morning_prefetch (user_id, ist_date, fetched_at, payload_json) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, ist_date) DO UPDATE SET fetched_at = excluded.fetched_at, payload_json = excluded.payload_json`,
    [userId, valid.ist_date, now.toISOString(), JSON.stringify(valid)],
  );
  await db.runAsync("DELETE FROM cached_morning_prefetch WHERE user_id = ? AND ist_date < ?", [userId, valid.ist_date]);
}

/** The bundle for exactly `istDate`, or null (missing, other day, or unreadable). Yesterday's bundle is never served. */
export async function loadMorningPrefetch(db: SqlDatabase, userId: string, istDate: string): Promise<CachedMorningPrefetch | null> {
  const row = await db.getFirstAsync<{ ist_date: string; fetched_at: string; payload_json: string }>(
    "SELECT ist_date, fetched_at, payload_json FROM cached_morning_prefetch WHERE user_id = ? AND ist_date = ?",
    [userId, istDate],
  );
  if (!row) return null;
  try {
    const parsed = MorningPrefetchPayloadSchema.safeParse(JSON.parse(row.payload_json));
    return parsed.success ? { istDate: row.ist_date, fetchedAt: row.fetched_at, payload: parsed.data } : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* cached_home_snapshots                                                      */
/* -------------------------------------------------------------------------- */

export const SNAPSHOT_SCHEMAS = {
  MR_KPI: MrKpiSnapshotSchema,
  ASM_HOME: AsmHomeSourceSchema,
  NOTIFICATIONS: NotificationsSnapshotSchema,
  TERRITORY: TerritorySnapshotSchema,
} as const;

export type SnapshotType = keyof typeof SNAPSHOT_SCHEMAS;
export type SnapshotValue<T extends SnapshotType> = z.output<(typeof SNAPSHOT_SCHEMAS)[T]>;
export type CachedSnapshot<T extends SnapshotType> = { fetchedAt: string; data: SnapshotValue<T> };

export async function saveSnapshot<T extends SnapshotType>(
  db: SqlDatabase,
  userId: string,
  type: T,
  data: SnapshotValue<T>,
  now: Date = new Date(),
): Promise<void> {
  const valid = SNAPSHOT_SCHEMAS[type].parse(data);
  await db.runAsync(
    `INSERT INTO cached_home_snapshots (user_id, snapshot_type, fetched_at, payload_json) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, snapshot_type) DO UPDATE SET fetched_at = excluded.fetched_at, payload_json = excluded.payload_json`,
    [userId, type, now.toISOString(), JSON.stringify(valid)],
  );
}

export async function loadSnapshot<T extends SnapshotType>(db: SqlDatabase, userId: string, type: T): Promise<CachedSnapshot<T> | null> {
  const row = await db.getFirstAsync<{ fetched_at: string; payload_json: string }>(
    "SELECT fetched_at, payload_json FROM cached_home_snapshots WHERE user_id = ? AND snapshot_type = ?",
    [userId, type],
  );
  if (!row) return null;
  try {
    const parsed = SNAPSHOT_SCHEMAS[type].safeParse(JSON.parse(row.payload_json));
    return parsed.success ? { fetchedAt: row.fetched_at, data: parsed.data as SnapshotValue<T> } : null;
  } catch {
    return null;
  }
}
