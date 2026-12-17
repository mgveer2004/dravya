import { SYNC_BATCH_MAX_ITEMS, type SyncItem } from "@dravya/shared";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NetworkError } from "../src/api/errors";
import { getUserVersion, MIGRATIONS, runMigrations } from "../src/storage/database";
import {
  calculateSyncJitterMs,
  enqueueOutboxItem,
  getOutboxCounts,
  getPendingOutboxCount,
  markOutboxInFlight,
  markOutboxResult,
  peekOutboxBatch,
  recoverInFlightOutboxItems,
  SYNC_JITTER_MAX_MS,
  SYNC_JITTER_MIN_MS,
} from "../src/storage/outbox";
import type { SqlDatabase } from "../src/storage/sql";
import { OutboxFlusher } from "../src/sync/outbox-flusher";
import { newUuid, outboxFixture, wrapNodeSqlite } from "./support/fakes";

async function freshDb(): Promise<SqlDatabase> {
  const db = wrapNodeSqlite(":memory:");
  await runMigrations(db);
  return db;
}

/** Deterministic clock: each call is 1 ms later, so created_at order equals insertion order. */
function tickingClock(start = Date.parse("2026-12-07T05:00:00.000Z")) {
  let t = start;
  return () => new Date(t++);
}

describe("local database migrations", () => {
  it("migrates to the latest user_version and is idempotent", async () => {
    const db = await freshDb();
    assert.equal(await getUserVersion(db), MIGRATIONS.length);
    await runMigrations(db);
    assert.equal(await getUserVersion(db), MIGRATIONS.length);
  });

  it("indexes the outbox on (sync_status, priority, created_at)", async () => {
    const db = await freshDb();
    const cols = await db.getAllAsync<{ name: string }>("SELECT name FROM pragma_index_info('local_outbox_queue_dispatch_idx') ORDER BY seqno", []);
    assert.deepEqual(cols.map((c) => c.name), ["sync_status", "priority", "created_at"]);
  });

  it("rejects priorities outside 1–4", async () => {
    const db = await freshDb();
    await assert.rejects(
      db.runAsync(
        "INSERT INTO local_outbox_queue (client_uuid, priority, event_type, occurred_at, payload_json, created_at) VALUES (?, 5, 'X', 'x', '{}', 'x')",
        [newUuid()],
      ),
      /CHECK constraint failed/,
    );
  });

  it("enforces append-only: no deletes, immutable items, terminal statuses", async () => {
    const db = await freshDb();
    const id = await enqueueOutboxItem(db, outboxFixture(3), { newUuid });
    await assert.rejects(db.runAsync("DELETE FROM local_outbox_queue WHERE client_uuid = ?", [id]), /append-only/);
    await assert.rejects(db.runAsync("UPDATE local_outbox_queue SET payload_json = '{}' WHERE client_uuid = ?", [id]), /immutable/);

    await markOutboxInFlight(db, [id]);
    await markOutboxResult(db, [{ client_uuid: id, status: "ACCEPTED" }]);
    await assert.rejects(db.runAsync("UPDATE local_outbox_queue SET sync_status = 'PENDING' WHERE client_uuid = ?", [id]), /terminal/);
  });
});

describe("outbox priority ordering and batch cap", () => {
  it("dispatches priority 1 → 4, oldest first within a priority", async () => {
    const db = await freshDb();
    const clock = { newUuid, now: tickingClock() };
    const inserted: Record<string, number> = {};
    for (const p of [4, 3, 2, 1, 4, 2, 3, 1] as const) {
      inserted[await enqueueOutboxItem(db, outboxFixture(p), clock)] = p;
    }
    const batch = await peekOutboxBatch(db);
    assert.deepEqual(batch.map((r) => r.priority), [1, 1, 2, 2, 3, 3, 4, 4]);
    for (const row of batch) assert.equal(inserted[row.client_uuid], row.priority, "priority comes from SYNC_EVENT_PRIORITY");
    for (let i = 1; i < batch.length; i += 1) {
      const prev = batch[i - 1]!;
      const cur = batch[i]!;
      if (prev.priority === cur.priority) assert.ok(prev.created_at < cur.created_at);
    }
  });

  it("caps every batch at 100 items, even when asked for more", async () => {
    const db = await freshDb();
    const clock = { newUuid, now: tickingClock() };
    for (let i = 0; i < 150; i += 1) await enqueueOutboxItem(db, outboxFixture(((i % 4) + 1) as 1 | 2 | 3 | 4), clock);
    assert.equal((await peekOutboxBatch(db)).length, SYNC_BATCH_MAX_ITEMS);
    assert.equal((await peekOutboxBatch(db, 500)).length, SYNC_BATCH_MAX_ITEMS);
    assert.equal((await peekOutboxBatch(db, 7)).length, 7);
    assert.equal(await getPendingOutboxCount(db), 150);
  });

  it("rejects payloads that violate the shared sync contract at enqueue time", async () => {
    const db = await freshDb();
    await assert.rejects(
      enqueueOutboxItem(db, { event_type: "DLP_INCIDENT", occurred_at: "2026-12-07T05:00:00.000Z", payload: { incident_type: "SCREENSHOT" } as never }, { newUuid }),
    );
    assert.equal(await getPendingOutboxCount(db), 0);
  });

  it("applies results: ACCEPTED → SYNCED, retryable → PENDING with backoff, non-retryable → FAILED", async () => {
    const db = await freshDb();
    const now = new Date("2026-12-07T05:00:00.000Z");
    const [a, b, c] = [
      await enqueueOutboxItem(db, outboxFixture(1), { newUuid }),
      await enqueueOutboxItem(db, outboxFixture(2), { newUuid }),
      await enqueueOutboxItem(db, outboxFixture(3), { newUuid }),
    ];
    await markOutboxInFlight(db, [a, b, c]);
    await markOutboxResult(
      db,
      [
        { client_uuid: a, status: "ACCEPTED" },
        { client_uuid: b, status: "REJECTED", error_code: "JOINT_ACCURACY_TOO_LOW", retryable: true },
        { client_uuid: c, status: "REJECTED", error_code: "VALIDATION_FAILED", retryable: false },
      ],
      now,
    );
    const rows = await db.getAllAsync<{ client_uuid: string; sync_status: string; next_retry_at: string | null; attempt_count: number }>(
      "SELECT client_uuid, sync_status, next_retry_at, attempt_count FROM local_outbox_queue",
      [],
    );
    const byId = Object.fromEntries(rows.map((r) => [r.client_uuid, r]));
    assert.equal(byId[a]?.sync_status, "SYNCED");
    assert.equal(byId[b]?.sync_status, "PENDING");
    assert.ok((byId[b]?.next_retry_at ?? "") > now.toISOString());
    assert.equal(byId[c]?.sync_status, "FAILED");
    assert.equal(byId[a]?.attempt_count, 1);
    assert.equal(await getPendingOutboxCount(db), 1);
    const counts = await getOutboxCounts(db);
    assert.equal(counts.pending, 1);
    assert.equal(counts.failed, 1);
    assert.equal(counts.failedCode, "VALIDATION_FAILED");
    assert.equal((await peekOutboxBatch(db, 100, now)).length, 0, "the retry is not due yet");
  });

  it("counts background GPS rows separately from business records", async () => {
    const db = await freshDb();
    const clock = { newUuid, now: tickingClock() };
    await enqueueOutboxItem(db, outboxFixture(1), clock);
    await enqueueOutboxItem(db, outboxFixture(2), clock);
    for (let i = 0; i < 5; i += 1) await enqueueOutboxItem(db, outboxFixture(4), clock);
    const counts = await getOutboxCounts(db);
    assert.equal(counts.pending, 7);
    assert.equal(counts.pendingGps, 5);
    assert.equal(counts.failed, 0);
  });

  it("recovers rows left IN_FLIGHT by a crash", async () => {
    const db = await freshDb();
    const id = await enqueueOutboxItem(db, outboxFixture(4), { newUuid });
    await markOutboxInFlight(db, [id]);
    assert.equal((await peekOutboxBatch(db)).length, 0);
    assert.equal(await recoverInFlightOutboxItems(db), 1);
    assert.equal((await peekOutboxBatch(db)).length, 1);
  });
});

describe("sync jitter", () => {
  it("stays within 1000–5000 ms", () => {
    assert.equal(calculateSyncJitterMs(() => 0), SYNC_JITTER_MIN_MS);
    assert.equal(calculateSyncJitterMs(() => 0.999999), SYNC_JITTER_MAX_MS);
    assert.equal(calculateSyncJitterMs(() => 1), SYNC_JITTER_MAX_MS);
    assert.equal(calculateSyncJitterMs(() => -3), SYNC_JITTER_MIN_MS);
    assert.equal(calculateSyncJitterMs(() => 7), SYNC_JITTER_MAX_MS);
    for (let i = 0; i < 2000; i += 1) {
      const ms = calculateSyncJitterMs();
      assert.ok(ms >= 1000 && ms <= 5000, `${ms} within bounds`);
    }
  });
});

describe("OutboxFlusher", () => {
  it("drains in priority order, at most 100 items per POST /api/sync/batch", async () => {
    const db = await freshDb();
    const clock = { newUuid, now: tickingClock() };
    for (let i = 0; i < 230; i += 1) await enqueueOutboxItem(db, outboxFixture((4 - (i % 4)) as 1 | 2 | 3 | 4), clock);

    const batches: SyncItem[][] = [];
    const counts: number[] = [];
    const flusher = new OutboxFlusher({
      getDb: async () => db,
      postBatch: async (items) => {
        batches.push(items);
        return { results: items.map((i) => ({ client_uuid: i.client_uuid, status: "ACCEPTED" as const })) };
      },
      onPendingCountChanged: (n) => counts.push(n),
    });

    const result = await flusher.flushNow();
    assert.equal(result.stopReason, "DRAINED");
    assert.equal(result.accepted, 230);
    assert.deepEqual(batches.map((b) => b.length), [100, 100, 30]);
    const priorities = batches.flat().map((i) => ({ VISIT_SUBMISSION: 1, MR_DIVERTED: 2, DLP_INCIDENT: 3 })[i.event_type as string] ?? 4);
    assert.deepEqual(priorities, [...priorities].sort((x, y) => x - y), "global priority order across batches");
    assert.equal(await getPendingOutboxCount(db), 0);
    assert.deepEqual(counts, [0]);
  });

  it("offline: 50 GPS pings queued before a visit — on reconnect the visit is sent first, pings after in time order", async () => {
    const db = await freshDb();
    const clock = { newUuid, now: tickingClock() };
    const pingTimes: string[] = [];
    for (let i = 0; i < 50; i += 1) {
      const at = new Date(Date.parse("2026-12-07T05:00:00.000Z") + i * 60_000).toISOString();
      pingTimes.push(at);
      await enqueueOutboxItem(db, outboxFixture(4, at), clock);
    }
    const visit = await enqueueOutboxItem(db, outboxFixture(1, "2026-12-07T06:00:00.000Z"), clock);

    let online = false;
    const batches: SyncItem[][] = [];
    const flusher = new OutboxFlusher({
      getDb: async () => db,
      postBatch: async (items) => {
        if (!online) throw new NetworkError(false);
        batches.push(items);
        return { results: items.map((i) => ({ client_uuid: i.client_uuid, status: "ACCEPTED" as const })) };
      },
    });
    assert.equal((await flusher.flushNow()).stopReason, "NETWORK");
    online = true;
    assert.equal((await flusher.flushNow()).stopReason, "DRAINED");

    const sent = batches.flat();
    assert.equal(sent[0]?.client_uuid, visit, "the visit leads the first POST");
    assert.equal(sent[0]?.event_type, "VISIT_SUBMISSION");
    assert.deepEqual(sent.slice(1).map((i) => i.event_type), Array(50).fill("LOCATION_PING"));
    assert.deepEqual(sent.slice(1).map((i) => i.occurred_at), pingTimes);
  });

  it("business records fill whole batches ahead of a GPS backlog, oldest first within each group", async () => {
    const db = await freshDb();
    const clock = { newUuid, now: tickingClock() };
    const business: string[] = [];
    for (let i = 0; i < 260; i += 1) {
      await enqueueOutboxItem(db, outboxFixture(4), clock);
      if (i % 2 === 0) business.push(await enqueueOutboxItem(db, outboxFixture(i % 4 === 0 ? 1 : 2), clock));
    }
    const batches: SyncItem[][] = [];
    const flusher = new OutboxFlusher({
      getDb: async () => db,
      postBatch: async (items) => {
        batches.push(items);
        return { results: items.map((i) => ({ client_uuid: i.client_uuid, status: "ACCEPTED" as const })) };
      },
    });
    assert.equal((await flusher.flushNow()).stopReason, "DRAINED");

    const sent = batches.flat();
    const firstGps = sent.findIndex((i) => i.event_type === "LOCATION_PING");
    assert.equal(firstGps, business.length, "every business record goes before the first GPS ping");
    assert.ok(batches[0]!.every((i) => i.event_type !== "LOCATION_PING"), "the first batch is business only");
    const visits = sent.filter((i) => i.event_type === "VISIT_SUBMISSION").map((i) => i.client_uuid);
    const diverts = sent.filter((i) => i.event_type === "MR_DIVERTED").map((i) => i.client_uuid);
    assert.deepEqual(visits, business.filter((_, n) => n % 2 === 0), "visits keep their queue order");
    assert.deepEqual(diverts, business.filter((_, n) => n % 2 === 1), "diverts keep their queue order");
    assert.equal(sent.length, 260 + business.length);
  });

  it("leaves rows PENDING on a network failure and shares one flush between concurrent callers", async () => {
    const db = await freshDb();
    await enqueueOutboxItem(db, outboxFixture(2), { newUuid });
    let posts = 0;
    const flusher = new OutboxFlusher({
      getDb: async () => db,
      postBatch: async () => {
        posts += 1;
        throw new NetworkError(false);
      },
    });
    const [r1, r2] = await Promise.all([flusher.flushNow(), flusher.flushNow()]);
    assert.equal(r1, r2);
    assert.equal(r1.stopReason, "NETWORK");
    assert.equal(posts, 1);
    assert.equal((await peekOutboxBatch(db)).length, 1, "row is PENDING again");
  });

  it("schedules reconnect flushes with 1–5 s jitter", () => {
    const flusher = new OutboxFlusher({ getDb: async () => freshDb(), postBatch: async () => ({ results: [] as never }), random: () => 0.5 });
    const delay = flusher.scheduleReconnectFlush();
    flusher.abort();
    assert.equal(delay, 3000);
  });
});
