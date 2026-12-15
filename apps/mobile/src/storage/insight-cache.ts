import { MrPerformanceResponseSchema, MrPlannerResponseSchema, type MrPerformanceResponse, type MrPlannerResponse } from "@dravya/shared";
import type { z } from "zod";
import type { SqlDatabase } from "./sql";

/**
 * Last successful planner and performance payloads, scoped to the signed-in user.
 * A payload that no longer matches the contract is a cache miss.
 */

function parsePayload<T>(schema: z.ZodType<T>, json: string | null): T | null {
  if (!json) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function plannerCacheKey(from: string, to: string): string {
  return `${from}|${to}`;
}

export function performanceCacheKey(period: "month" | "today", month: string): string {
  return `${period}|${month}`;
}

export async function readPlannerCache(db: SqlDatabase, userId: string, from: string, to: string): Promise<MrPlannerResponse | null> {
  const row = await db.getFirstAsync<{ payload_json: string }>(
    "SELECT payload_json FROM planner_cache WHERE user_id = ? AND cache_key = ?",
    [userId, plannerCacheKey(from, to)],
  );
  const body = parsePayload(MrPlannerResponseSchema, row?.payload_json ?? null);
  if (!body || body.from !== from || body.to !== to) return null;
  return body;
}

export async function writePlannerCache(db: SqlDatabase, userId: string, body: MrPlannerResponse, now: Date = new Date()): Promise<void> {
  await db.runAsync(
    `INSERT INTO planner_cache (user_id, cache_key, fetched_at, payload_json) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, cache_key) DO UPDATE SET fetched_at = excluded.fetched_at, payload_json = excluded.payload_json`,
    [userId, plannerCacheKey(body.from, body.to), now.toISOString(), JSON.stringify(body)],
  );
}

export async function readPerformanceCache(
  db: SqlDatabase,
  userId: string,
  period: "month" | "today",
  month: string,
): Promise<MrPerformanceResponse | null> {
  const row = await db.getFirstAsync<{ payload_json: string }>(
    "SELECT payload_json FROM performance_cache WHERE user_id = ? AND cache_key = ?",
    [userId, performanceCacheKey(period, month)],
  );
  const body = parsePayload(MrPerformanceResponseSchema, row?.payload_json ?? null);
  if (!body || body.period !== period || body.monthYear !== month) return null;
  return body;
}

export async function writePerformanceCache(db: SqlDatabase, userId: string, body: MrPerformanceResponse, now: Date = new Date()): Promise<void> {
  await db.runAsync(
    `INSERT INTO performance_cache (user_id, cache_key, fetched_at, payload_json) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, cache_key) DO UPDATE SET fetched_at = excluded.fetched_at, payload_json = excluded.payload_json`,
    [userId, performanceCacheKey(body.period, body.monthYear), now.toISOString(), JSON.stringify(body)],
  );
}
