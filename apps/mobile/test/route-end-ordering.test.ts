import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SyncItem, SyncItemResult } from "@dravya/shared";
import { DEFAULT_TRACKER_CONFIG } from "../src/features/tracker/config";
import {
  enqueueOutboxItem,
  findOpenStopWork,
  holdRouteEndUntilStopWork,
  markOutboxInFlight,
  markOutboxResult,
  requeueOutboxItems,
  type OutboxRow,
} from "../src/storage/outbox";
import type { SqlDatabase } from "../src/storage/sql";
import { OutboxFlusher } from "../src/sync/outbox-flusher";
import { newUuid, outboxFixture } from "./support/fakes";
import { plan, stop } from "./support/home-fixtures";
import { BASE, DAY_NOTE, doctorAt, north } from "./support/tracker-fixtures";
import { createRuntimeHarness, freshTrackerDb } from "./support/tracker-hardware";

const DWELL = DEFAULT_TRACKER_CONFIG.doorstepDwellSec;
const FAR_FUTURE = "2099-01-01T00:00:00.000Z";
const PLAN = "11111111-1111-4111-8111-111111111111";
const STALE_TARGET = "44444444-4444-4444-8444-444444444444";

function visitItem(targetId: string) {
  const item = outboxFixture(1);
  return { ...item, payload: { ...item.payload, route_stop_target_id: targetId } };
}

async function statusOf(db: SqlDatabase, eventType: string) {
  return db.getFirstAsync<{ client_uuid: string; sync_status: string; next_retry_at: string | null; last_error: string | null }>(
    "SELECT client_uuid, sync_status, next_retry_at, last_error FROM local_outbox_queue WHERE event_type = ? ORDER BY rowid DESC LIMIT 1",
    [eventType],
  );
}

async function acceptRouteStart(db: SqlDatabase) {
  const start = await statusOf(db, "ROUTE_START");
  assert.ok(start);
  await markOutboxInFlight(db, [start.client_uuid]);
  await markOutboxResult(db, [{ client_uuid: start.client_uuid, status: "ACCEPTED" }]);
}

/**
 * The device repro: Stop 1's visit was logged, its first send hit a server fault and is backing off for 30 minutes,
 * then the MR taps End Route. ROUTE_START already landed.
 */
async function endRouteWithBackedOffVisit() {
  const doctor = doctorAt(BASE);
  const h = await createRuntimeHarness({ online: true });
  await h.runtime.startRoute(plan([stop(1, [doctor]), stop(2, [doctorAt(north(5000), "FRONT_DOOR", "Dr. Iyer")])]));
  await acceptRouteStart(h.db);
  await h.runtime.handleLocationPing(h.clock.fix(north(10)));
  h.clock.advance(DWELL);
  await h.runtime.handleClockTick();
  await h.runtime.submitEntityResolution(doctor.id, "DID_NOT_MEET", [visitItem(doctor.id)]);
  await h.db.runAsync(
    "UPDATE local_outbox_queue SET attempt_count = 1, last_error = 'INTERNAL_ERROR', next_retry_at = ? WHERE event_type = 'VISIT_SUBMISSION'",
    [FAR_FUTURE],
  );
  await h.runtime.endRoute(DAY_NOTE);
  return h;
}

function recordingFlusher(db: SqlDatabase, answer: (item: SyncItem) => SyncItemResult) {
  const batches: string[][] = [];
  const flusher = new OutboxFlusher({
    getDb: async () => db,
    newUuid,
    postBatch: async (items) => {
      batches.push(items.map((item) => item.event_type));
      return { results: items.map(answer) };
    },
  });
  return { flusher, batches };
}

const accepted = (item: SyncItem): SyncItemResult => ({ client_uuid: item.client_uuid, status: "ACCEPTED" });
const rejectVisit =
  (error_code: "INTERNAL_ERROR" | "NOT_FOUND", retryable: boolean) =>
  (item: SyncItem): SyncItemResult =>
    item.event_type === "VISIT_SUBMISSION" ? { client_uuid: item.client_uuid, status: "REJECTED", error_code, retryable } : accepted(item);

describe("End Route never overtakes a visit", () => {
  it("End Route clears the visit's backoff, sends it in its own batch first, then ROUTE_ENDED in the same flush", async () => {
    const h = await endRouteWithBackedOffVisit();
    assert.equal((await statusOf(h.db, "VISIT_SUBMISSION"))?.next_retry_at, null, "End Route made the backed-off visit due now");

    const { flusher, batches } = recordingFlusher(h.db, accepted);
    const result = await flusher.flushNow();

    assert.equal(result.stopReason, "DRAINED");
    assert.equal(batches.length, 2, "no 30-second wait for the next poll");
    assert.ok(batches[0]?.includes("VISIT_SUBMISSION"));
    assert.equal(batches[0]?.includes("ROUTE_ENDED"), false, "never in the same HTTP batch as the visit");
    assert.deepEqual(batches[1], ["ROUTE_ENDED"]);
    assert.equal((await statusOf(h.db, "VISIT_SUBMISSION"))?.sync_status, "SYNCED");
    assert.equal((await statusOf(h.db, "ROUTE_ENDED"))?.sync_status, "SYNCED");
  });

  it("a retryable INTERNAL_ERROR on the visit keeps ROUTE_ENDED back until the visit is accepted", async () => {
    const h = await endRouteWithBackedOffVisit();
    const failing = recordingFlusher(h.db, rejectVisit("INTERNAL_ERROR", true));
    await failing.flusher.flushNow();

    assert.equal(failing.batches.length, 1);
    assert.equal(failing.batches.flat().includes("ROUTE_ENDED"), false);
    assert.equal((await statusOf(h.db, "VISIT_SUBMISSION"))?.sync_status, "PENDING");
    assert.equal((await statusOf(h.db, "ROUTE_ENDED"))?.sync_status, "PENDING");

    // Rejected outright (FAILED) with the same retryable code: still held, Sync Issues offers Retry.
    await h.db.runAsync("UPDATE local_outbox_queue SET next_retry_at = NULL WHERE event_type = 'VISIT_SUBMISSION'", []);
    const failedHard = recordingFlusher(h.db, rejectVisit("INTERNAL_ERROR", false));
    await failedHard.flusher.flushNow();
    assert.deepEqual(failedHard.batches, [["VISIT_SUBMISSION"]]);
    assert.equal((await statusOf(h.db, "VISIT_SUBMISSION"))?.sync_status, "FAILED");
    assert.equal((await statusOf(h.db, "ROUTE_ENDED"))?.sync_status, "PENDING", "held behind a retryable FAILED visit");

    const visit = await statusOf(h.db, "VISIT_SUBMISSION");
    await requeueOutboxItems(h.db, [visit!.client_uuid]);
    const recovered = recordingFlusher(h.db, accepted);
    await recovered.flusher.flushNow();
    assert.deepEqual(recovered.batches, [["VISIT_SUBMISSION"], ["ROUTE_ENDED"]]);
    assert.equal((await statusOf(h.db, "ROUTE_ENDED"))?.sync_status, "SYNCED");
  });

  it("a permanent NOT_FOUND rejection does not deadlock ROUTE_ENDED", async () => {
    const h = await endRouteWithBackedOffVisit();
    const { flusher, batches } = recordingFlusher(h.db, rejectVisit("NOT_FOUND", false));
    const result = await flusher.flushNow();

    assert.equal(result.stopReason, "DRAINED");
    assert.equal(batches.length, 2);
    assert.equal(batches[0]?.includes("ROUTE_ENDED"), false);
    assert.deepEqual(batches[1], ["ROUTE_ENDED"]);
    assert.equal((await statusOf(h.db, "VISIT_SUBMISSION"))?.last_error, "NOT_FOUND");
    assert.equal((await statusOf(h.db, "ROUTE_ENDED"))?.sync_status, "SYNCED");
  });

  it("an old retryable failure from a route this phone no longer knows never holds today's End Route", async () => {
    const db = await freshTrackerDb();
    const stale = await enqueueOutboxItem(db, visitItem(STALE_TARGET), { newUuid });
    await markOutboxInFlight(db, [stale]);
    await markOutboxResult(db, [{ client_uuid: stale, status: "REJECTED", error_code: "INTERNAL_ERROR", retryable: false }]);
    const open = await findOpenStopWork(db);
    assert.deepEqual({ plans: [...open.plans], anyRoute: open.anyRoute }, { plans: [], anyRoute: false });

    // The same row still unsent (route unknown) holds every End Route until the server answers it.
    await requeueOutboxItems(db, [stale]);
    assert.equal((await findOpenStopWork(db)).anyRoute, true);
  });

  it("holdRouteEndUntilStopWork drops only the End Route of a route with open stop work", () => {
    const row = (event_type: OutboxRow["event_type"], routePlanId: string): OutboxRow => ({
      client_uuid: newUuid(),
      priority: 2,
      event_type,
      occurred_at: "2026-12-07T05:00:00.000Z",
      payload_json: JSON.stringify({ route_plan_id: routePlanId }),
      sync_status: "PENDING",
      attempt_count: 0,
      next_retry_at: null,
      created_at: "2026-12-07T05:00:00.000Z",
      last_error: null,
    });
    const end = row("ROUTE_ENDED", PLAN);
    const otherEnd = row("ROUTE_ENDED", "22222222-2222-4222-8222-222222222222");
    const divert = row("MR_DIVERTED", PLAN);
    const rows = [divert, end, otherEnd];

    assert.deepEqual(holdRouteEndUntilStopWork(rows, { plans: new Set([PLAN]), anyRoute: false }), [divert, otherEnd]);
    assert.deepEqual(holdRouteEndUntilStopWork(rows, { plans: new Set(), anyRoute: true }), [divert]);
    assert.deepEqual(holdRouteEndUntilStopWork(rows, { plans: new Set(), anyRoute: false }), rows);
  });
});
