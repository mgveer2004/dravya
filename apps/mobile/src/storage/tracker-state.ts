import type { TrackingSetting } from "@dravya/shared";
import { DEFAULT_TRACKER_CONFIG, trackerConfigFromSettings, type TrackerConfig } from "../features/tracker/config";
import { trackerEventToOutboxItem } from "../features/tracker/outbox-mappers";
import { TRACKER_STATE_VERSION, TrackerStateSchema, type TrackerEvent, type TrackerState, type TrackerStep } from "../features/tracker/types";
import { APP_META, getMeta, setMeta } from "./app-meta";
import { enqueueOutboxItem, type EnqueueableItem, type OutboxClock } from "./outbox";
import { inTransaction, type SqlDatabase } from "./sql";

/* -------------------------------------------------------------------------- */
/* tracker_state (migration v4)                                               */
/* -------------------------------------------------------------------------- */

export async function saveTrackerState(db: SqlDatabase, userId: string, state: TrackerState, now: Date = new Date()): Promise<void> {
  const valid = TrackerStateSchema.parse(state);
  await db.runAsync(
    `INSERT INTO tracker_state (user_id, route_plan_id, state_version, state_json, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET route_plan_id = excluded.route_plan_id, state_version = excluded.state_version,
       state_json = excluded.state_json, updated_at = excluded.updated_at`,
    [userId, valid.routePlanId, valid.version, JSON.stringify(valid), now.toISOString()],
  );
}

/** The persisted tracker, or null when there is none or it no longer matches the current state schema. */
export async function loadTrackerState(db: SqlDatabase, userId: string): Promise<TrackerState | null> {
  const row = await db.getFirstAsync<{ state_version: number; state_json: string }>(
    "SELECT state_version, state_json FROM tracker_state WHERE user_id = ?",
    [userId],
  );
  if (!row || row.state_version !== TRACKER_STATE_VERSION) return null;
  try {
    const parsed = TrackerStateSchema.safeParse(JSON.parse(row.state_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function clearTrackerState(db: SqlDatabase, userId: string): Promise<void> {
  await db.runAsync("DELETE FROM tracker_state WHERE user_id = ?", [userId]);
}

/* -------------------------------------------------------------------------- */
/* Outbox wiring                                                              */
/* -------------------------------------------------------------------------- */

/** Appends the sync-batch items for the events (UI-only events are skipped); returns their client_uuids in order. */
export async function enqueueTrackerEvents(db: SqlDatabase, events: readonly TrackerEvent[], clock: OutboxClock): Promise<string[]> {
  const clientUuids: string[] = [];
  for (const event of events) {
    const item = trackerEventToOutboxItem(event);
    if (item) clientUuids.push(await enqueueOutboxItem(db, item, clock));
  }
  return clientUuids;
}

/** Runs inside the commit transaction, after the outbox rows and the new tracker state are written. */
export type TrackerCommitEffect = (db: SqlDatabase) => Promise<void>;

/**
 * Persists one engine step atomically: the outbox rows and the new state commit together, so an app kill between
 * them can neither lose an alert nor replay it on the next launch. `extraItems` (a heartbeat, a visit submission)
 * are appended after the step's own events. `effect` (draft delete, local stage, launch-survey completion) shares
 * that same transaction and rolls back with the visit if it throws.
 */
export async function commitTrackerStep(
  db: SqlDatabase,
  userId: string,
  step: TrackerStep,
  clock: OutboxClock,
  extraItems: readonly EnqueueableItem[] = [],
  effect?: TrackerCommitEffect,
): Promise<string[]> {
  let clientUuids: string[] = [];
  await inTransaction(db, async () => {
    clientUuids = await enqueueTrackerEvents(db, step.events, clock);
    for (const item of extraItems) clientUuids.push(await enqueueOutboxItem(db, item, clock));
    await saveTrackerState(db, userId, step.nextState, (clock.now ?? (() => new Date()))());
    if (effect) await effect(db);
  });
  return clientUuids;
}

/* -------------------------------------------------------------------------- */
/* Cached system_settings                                                     */
/* -------------------------------------------------------------------------- */

export async function saveTrackingSettings(db: SqlDatabase, items: readonly TrackingSetting[], now: Date = new Date()): Promise<void> {
  const values = Object.fromEntries(items.map((item) => [item.key, item.value]));
  await setMeta(db, APP_META.trackingSettings, { values, fetched_at: now.toISOString() }, now);
}

/** Thresholds from the cached system_settings, falling back to the seed defaults for anything missing. */
export async function loadTrackerConfig(db: SqlDatabase): Promise<TrackerConfig> {
  const cached = await getMeta(db, APP_META.trackingSettings);
  return cached ? trackerConfigFromSettings(cached.values) : { ...DEFAULT_TRACKER_CONFIG };
}
