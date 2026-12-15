import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { routeStartToOutboxItem } from "../src/features/tracker/outbox-mappers";
import type { LocationPing } from "../src/features/tracker/types";
import { runMigrations } from "../src/storage/database";
import {
  enqueueOutboxItem,
  getOutboxCounts,
  holdDependentsUntilStart,
  markOutboxInFlight,
  markOutboxResult,
  peekOutboxBatch,
  requeueOutboxItems,
  type OutboxRow,
} from "../src/storage/outbox";
import type { SqlDatabase } from "../src/storage/sql";
import { OutboxFlusher } from "../src/sync/outbox-flusher";
import { ROUTE_START_RECOVERY_CAP } from "../src/sync/route-start-recovery";
import { newUuid, outboxFixture, wrapNodeSqlite } from "./support/fakes";
import { USER_ID } from "./support/home-fixtures";

const PLAN = "11111111-1111-4111-8111-111111111111";
const OTHER_PLAN = "22222222-2222-4222-8222-222222222222";
const CURRENT_TARGET = "33333333-3333-4333-8333-333333333333";
const OLD_TARGET = "44444444-4444-4444-8444-444444444444";
const STARTED_AT = Date.parse("2026-12-07T03:00:00.000Z");

const FIX: LocationPing = { lat: 12.9716, lng: 77.5946, accuracyM: 8, timestampMs: STARTED_AT, monotonicMs: 1, mocked: false };

async function freshDb(): Promise<SqlDatabase> {
  const db = wrapNodeSqlite(":memory:");
  await runMigrations(db);
  return db;
}

function tickingClock(start = Date.parse("2026-12-07T05:00:00.000Z")) {
  let t = start;
  return () => new Date(t++);
}

function startItem(routePlanId = PLAN, fix: LocationPing | null = FIX) {
  return routeStartToOutboxItem({ routePlanId, startedAtMs: STARTED_AT, platform: "ANDROID", fix });
}

function visitItem(targetId: string) {
  const item = outboxFixture(1);
  return { ...item, payload: { ...item.payload, route_stop_target_id: targetId } };
}

async function failRow(db: SqlDatabase, id: string, code: string) {
  await markOutboxInFlight(db, [id]);
  await markOutboxResult(db, [{ client_uuid: id, status: "REJECTED", error_code: code as "ROUTE_NOT_STARTED", retryable: false }]);
}

async function saveTracker(db: SqlDatabase, entityId: string) {
  const state = {
    status: "TRACKING",
    routePlanId: PLAN,
    startedAtMs: STARTED_AT,
    platform: "ANDROID",
    lastFix: { lat: FIX.lat, lng: FIX.lng, accuracyM: FIX.accuracyM, timestampMs: FIX.timestampMs },
    stops: [{ entities: [{ entityId }] }],
  };
  await db.runAsync(
    `INSERT INTO tracker_state (user_id, route_plan_id, state_version, state_json, updated_at) VALUES (?, ?, 1, ?, ?)`,
    [USER_ID, PLAN, JSON.stringify(state), new Date(STARTED_AT).toISOString()],
  );
}

async function saveMorning(db: SqlDatabase, targetIds: string[]) {
  const payload = {
    ist_date: "2026-12-07",
    route_plans: [
      {
        id: PLAN,
        plan_date: "2026-12-07",
        status: "PUBLISHED",
        day_type: "WORKDAY",
        route_started_at: null,
        route_ended_at: null,
        stops: [{ targets: targetIds.map((id) => ({ id, status: "PLANNED" })) }],
      },
    ],
  };
  await db.runAsync(
    `INSERT INTO cached_morning_prefetch (ist_date, user_id, fetched_at, payload_json) VALUES (?, ?, ?, ?)`,
    ["2026-12-07", USER_ID, "2026-12-07T01:00:00.000Z", JSON.stringify(payload)],
  );
}

function outboxRow(overrides: Partial<OutboxRow> & Pick<OutboxRow, "event_type" | "payload_json">): OutboxRow {
  return {
    client_uuid: newUuid(),
    priority: 1,
    occurred_at: "2026-12-07T05:00:00.000Z",
    sync_status: "PENDING",
    attempt_count: 0,
    next_retry_at: null,
    created_at: "2026-12-07T05:00:00.000Z",
    last_error: null,
    ...overrides,
  };
}

describe("ROUTE_START outbox ordering and recovery", () => {
  it("peeks ROUTE_START ahead of an older visit", async () => {
    const db = await freshDb();
    const clock = { newUuid, now: tickingClock() };
    await enqueueOutboxItem(db, visitItem(CURRENT_TARGET), clock);
    await enqueueOutboxItem(db, startItem(), clock);
    const batch = await peekOutboxBatch(db);
    assert.deepEqual(batch.map((row) => row.event_type), ["ROUTE_START", "VISIT_SUBMISSION"]);
  });

  it("holds visits while ROUTE_START is not in this batch, and releases them when it is", () => {
    const start = outboxRow({ event_type: "ROUTE_START", payload_json: JSON.stringify({ route_plan_id: PLAN }) });
    const visit = outboxRow({ event_type: "VISIT_SUBMISSION", payload_json: JSON.stringify({ route_stop_target_id: CURRENT_TARGET }) });
    const ended = outboxRow({ event_type: "ROUTE_ENDED", payload_json: JSON.stringify({ route_plan_id: PLAN }) });
    const ping = outboxRow({ event_type: "LOCATION_PING", payload_json: "{}" });
    const other = outboxRow({ event_type: "ROUTE_ENDED", payload_json: JSON.stringify({ route_plan_id: OTHER_PLAN }) });

    const held = holdDependentsUntilStart([visit, ended, ping, other], new Set([PLAN]));
    assert.deepEqual(held.map((row) => row.event_type), ["LOCATION_PING", "ROUTE_ENDED"]);
    assert.equal(held[1]?.payload_json.includes(OTHER_PLAN), true);

    const released = holdDependentsUntilStart([start, visit, ended], new Set([PLAN]));
    assert.deepEqual(released.map((row) => row.client_uuid), [start.client_uuid, visit.client_uuid, ended.client_uuid]);
  });

  it("lets a FAILED row return to PENDING, and keeps SYNCED terminal", async () => {
    const db = await freshDb();
    const failed = await enqueueOutboxItem(db, visitItem(CURRENT_TARGET), { newUuid });
    await failRow(db, failed, "ROUTE_NOT_STARTED");
    await requeueOutboxItems(db, [failed]);
    const row = await db.getFirstAsync<{ sync_status: string; last_error: string | null }>(
      "SELECT sync_status, last_error FROM local_outbox_queue WHERE client_uuid = ?",
      [failed],
    );
    assert.equal(row?.sync_status, "PENDING");
    assert.equal(row?.last_error, null);

    const synced = await enqueueOutboxItem(db, startItem(), { newUuid });
    await markOutboxInFlight(db, [synced]);
    await markOutboxResult(db, [{ client_uuid: synced, status: "ACCEPTED" }]);
    await assert.rejects(db.runAsync("UPDATE local_outbox_queue SET sync_status = 'PENDING' WHERE client_uuid = ?", [synced]), /terminal/);
  });

  it("replays ROUTE_START ahead of a visit the server rejected with ROUTE_NOT_STARTED", async () => {
    const db = await freshDb();
    await saveTracker(db, CURRENT_TARGET);
    const visit = await enqueueOutboxItem(db, visitItem(CURRENT_TARGET), { newUuid, now: tickingClock() });
    await failRow(db, visit, "ROUTE_NOT_STARTED");
    assert.equal((await getOutboxCounts(db)).failed, 1);

    const seen: string[][] = [];
    const flusher = new OutboxFlusher({
      getDb: async () => db,
      newUuid,
      postBatch: async (items) => {
        seen.push(items.map((item) => item.event_type));
        return { results: items.map((item) => ({ client_uuid: item.client_uuid, status: "ACCEPTED" as const })) };
      },
    });

    const result = await flusher.flushNow();
    assert.equal(result.stopReason, "DRAINED");
    assert.equal(result.rejected, 0);
    assert.deepEqual(seen, [["ROUTE_START", "VISIT_SUBMISSION"]]);
    const counts = await getOutboxCounts(db);
    assert.equal(counts.failed, 0);
    assert.equal(counts.pending, 0);
    const rows = await db.getAllAsync<{ event_type: string; sync_status: string }>(
      "SELECT event_type, sync_status FROM local_outbox_queue ORDER BY rowid",
      [],
    );
    assert.deepEqual(
      rows.map((row) => ({ event_type: row.event_type, sync_status: row.sync_status })),
      [
        { event_type: "VISIT_SUBMISSION", sync_status: "SYNCED" },
        { event_type: "ROUTE_START", sync_status: "SYNCED" },
      ],
    );
  });

  it("requeues a visit when a previously SYNCED start no longer exists on the server", async () => {
    const db = await freshDb();
    await saveTracker(db, CURRENT_TARGET);
    const clock = { newUuid, now: tickingClock() };
    const start = await enqueueOutboxItem(db, startItem(), clock);
    await markOutboxInFlight(db, [start]);
    await markOutboxResult(db, [{ client_uuid: start, status: "ACCEPTED" }]);
    const visit = await enqueueOutboxItem(db, visitItem(CURRENT_TARGET), clock);

    let call = 0;
    const flusher = new OutboxFlusher({
      getDb: async () => db,
      newUuid,
      postBatch: async (items) => {
        call += 1;
        if (call === 1) {
          assert.deepEqual(items.map((item) => item.event_type), ["VISIT_SUBMISSION"]);
          return {
            results: items.map((item) => ({
              client_uuid: item.client_uuid,
              status: "REJECTED" as const,
              error_code: "ROUTE_NOT_STARTED" as const,
              retryable: false,
            })),
          };
        }
        return { results: items.map((item) => ({ client_uuid: item.client_uuid, status: "ACCEPTED" as const })) };
      },
    });

    const result = await flusher.flushNow();
    assert.equal(result.stopReason, "DRAINED");
    assert.equal(result.rejected, 0);
    assert.equal(call, 2);
    const rows = await db.getAllAsync<{ event_type: string; sync_status: string }>(
      "SELECT event_type, sync_status FROM local_outbox_queue ORDER BY rowid",
      [],
    );
    assert.deepEqual(
      rows.map((row) => ({ event_type: row.event_type, sync_status: row.sync_status })),
      [
        { event_type: "ROUTE_START", sync_status: "SYNCED" },
        { event_type: "VISIT_SUBMISSION", sync_status: "SYNCED" },
        { event_type: "ROUTE_START", sync_status: "SYNCED" },
      ],
    );
    assert.equal(typeof visit, "string");
  });

  it("does not send a visit while its ROUTE_START is still waiting out its backoff", async () => {
    const db = await freshDb();
    const clock = { newUuid, now: tickingClock() };
    const start = await enqueueOutboxItem(db, startItem(), clock);
    await db.runAsync("UPDATE local_outbox_queue SET next_retry_at = ? WHERE client_uuid = ?", ["2099-01-01T00:00:00.000Z", start]);
    await enqueueOutboxItem(db, visitItem(CURRENT_TARGET), clock);

    let posted = 0;
    const flusher = new OutboxFlusher({
      getDb: async () => db,
      newUuid,
      postBatch: async () => {
        posted += 1;
        return { results: [] };
      },
    });
    const result = await flusher.flushNow();
    assert.equal(result.stopReason, "DRAINED");
    assert.equal(posted, 0);
    const visit = await db.getFirstAsync<{ sync_status: string }>(
      "SELECT sync_status FROM local_outbox_queue WHERE event_type = 'VISIT_SUBMISSION'",
      [],
    );
    assert.equal(visit?.sync_status, "PENDING");
  });

  it("hides failed rows from a deleted plan and keeps a current ROUTE_NOT_STARTED visit", async () => {
    const db = await freshDb();
    await saveMorning(db, [CURRENT_TARGET]);
    await saveTracker(db, CURRENT_TARGET);
    const clock = { newUuid, now: tickingClock() };
    const current = await enqueueOutboxItem(db, visitItem(CURRENT_TARGET), clock);
    const staleTarget = await enqueueOutboxItem(db, visitItem(OLD_TARGET), clock);
    const staleEnd = await enqueueOutboxItem(
      db,
      { event_type: "ROUTE_ENDED", occurred_at: "2026-12-07T05:00:00.000Z", payload: { route_plan_id: OTHER_PLAN, eod_note: "Old day note" } },
      clock,
    );
    const freshEnd = await enqueueOutboxItem(
      db,
      { event_type: "ROUTE_ENDED", occurred_at: "2026-12-07T05:00:00.000Z", payload: { route_plan_id: PLAN, eod_note: "Reset day note" } },
      clock,
    );
    for (const id of [current, staleTarget, staleEnd, freshEnd]) await failRow(db, id, "ROUTE_NOT_STARTED");

    const counts = await getOutboxCounts(db);
    assert.equal(counts.failed, 1);
    assert.equal(counts.failedCode, "ROUTE_NOT_STARTED");
  });

  it("stops ROUTE_NOT_STARTED recovery after the cap instead of looping", async () => {
    const db = await freshDb();
    await saveTracker(db, CURRENT_TARGET);
    const clock = { newUuid, now: tickingClock() };
    const start = await enqueueOutboxItem(db, startItem(), clock);
    await markOutboxInFlight(db, [start]);
    await markOutboxResult(db, [{ client_uuid: start, status: "ACCEPTED" }]);
    await enqueueOutboxItem(db, visitItem(CURRENT_TARGET), clock);

    let posts = 0;
    const flusher = new OutboxFlusher({
      getDb: async () => db,
      newUuid,
      postBatch: async (items) => {
        posts += 1;
        return {
          results: items.map((item) =>
            item.event_type === "ROUTE_START"
              ? { client_uuid: item.client_uuid, status: "ACCEPTED" as const }
              : {
                  client_uuid: item.client_uuid,
                  status: "REJECTED" as const,
                  error_code: "ROUTE_NOT_STARTED" as const,
                  retryable: false,
                },
          ),
        };
      },
    });

    const first = await flusher.flushNow();
    assert.equal(first.stopReason, "DRAINED");
    assert.equal(posts, 1 + ROUTE_START_RECOVERY_CAP);
    const starts = await db.getAllAsync<{ sync_status: string }>(
      "SELECT sync_status FROM local_outbox_queue WHERE event_type = 'ROUTE_START'",
      [],
    );
    assert.equal(starts.length, 1 + ROUTE_START_RECOVERY_CAP);
    assert.equal(starts.every((row) => row.sync_status === "SYNCED"), true);
    const visit = await db.getFirstAsync<{ sync_status: string; last_error: string | null }>(
      "SELECT sync_status, last_error FROM local_outbox_queue WHERE event_type = 'VISIT_SUBMISSION'",
      [],
    );
    assert.equal(visit?.sync_status, "FAILED");
    assert.equal(visit?.last_error, "ROUTE_NOT_STARTED");

    const second = await flusher.flushNow();
    assert.equal(second.stopReason, "DRAINED");
    assert.equal(posts, 1 + ROUTE_START_RECOVERY_CAP);
    assert.equal(second.sent, 0);
    const again = await db.getFirstAsync<{ sync_status: string; n: number }>(
      `SELECT
         (SELECT sync_status FROM local_outbox_queue WHERE event_type = 'VISIT_SUBMISSION') AS sync_status,
         (SELECT COUNT(*) FROM local_outbox_queue WHERE event_type = 'ROUTE_START') AS n`,
      [],
    );
    assert.equal(again?.sync_status, "FAILED");
    assert.equal(again?.n, 1 + ROUTE_START_RECOVERY_CAP);
  });
});
