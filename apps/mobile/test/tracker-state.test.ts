import { EOD_NOTE_TOO_SHORT_MESSAGE, SYNC_EVENT_PRIORITY, SyncItemSchema } from "@dravya/shared";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { DEFAULT_TRACKER_CONFIG } from "../src/features/tracker/config";
import { trackerEventToOutboxItem } from "../src/features/tracker/outbox-mappers";
import type { TrackerEvent } from "../src/features/tracker/types";
import { getUserVersion, MIGRATIONS, runMigrations } from "../src/storage/database";
import { enqueueOutboxItem, peekOutboxBatch, toSyncItem } from "../src/storage/outbox";
import type { SqlDatabase } from "../src/storage/sql";
import {
  clearTrackerState,
  commitTrackerStep,
  enqueueTrackerEvents,
  loadTrackerConfig,
  loadTrackerState,
  saveTrackerState,
  saveTrackingSettings,
} from "../src/storage/tracker-state";
import { createTempSqliteDriver, newUuid, outboxFixture, wrapNodeSqlite } from "./support/fakes";
import { plan, stop, USER_ID } from "./support/home-fixtures";
import { BASE, chemistAt, createTrackerSim, doctorAt, north, ofType } from "./support/tracker-fixtures";

const DWELL = DEFAULT_TRACKER_CONFIG.doorstepDwellSec;
const clock = { newUuid, now: () => new Date("2026-12-14T05:00:00.000Z") };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function freshDb(): Promise<SqlDatabase> {
  const db = wrapNodeSqlite(":memory:");
  await runMigrations(db);
  return db;
}

const outboxCount = async (db: SqlDatabase) => (await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM local_outbox_queue", []))?.n ?? 0;

/** Linked doctor + chemist stop, mid-visit: arrived, doctor dwell running, watermarks saved on both pins. */
function midVisit() {
  const doctor = doctorAt(BASE);
  const chemist = chemistAt(north(20));
  const later = doctorAt(north(5000));
  const sim = createTrackerSim(plan([stop(1, [doctor, chemist]), stop(2, [later])]));
  sim.ping(north(5), { accuracyM: 9 });
  sim.advance(25);
  sim.ping(north(6), { accuracyM: 14 });
  return { sim, doctor, chemist, later };
}

describe("SQLCipher migration v4 (tracker_state)", () => {
  it("upgrades a v3 database in place and keeps queued outbox rows", async () => {
    const db = wrapNodeSqlite(":memory:");
    for (const migration of MIGRATIONS.slice(0, 3)) await db.execAsync(migration);
    await db.execAsync("PRAGMA user_version = 3");
    await enqueueOutboxItem(db, outboxFixture(2), clock);

    assert.equal(await runMigrations(db), MIGRATIONS.length);
    assert.equal(await getUserVersion(db), MIGRATIONS.length);
    const tables = await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tracker_state'", []);
    assert.equal(tables.length, 1);
    assert.equal(await outboxCount(db), 1);
  });
});

describe("tracker state persistence", () => {
  it("restores the active stop, dwell clock and watermarks after the app is killed", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const { sim, doctor, chemist } = midVisit();
    const doctorPin = sim.pinIdOf(doctor.id);
    const chemistPin = sim.pinIdOf(chemist.id);
    assert.ok(sim.state.pins[doctorPin]?.dwellStartedAt);
    assert.ok(sim.state.pins[chemistPin]?.watermark);

    const first = await temp.driver.open("tracker.db");
    await runMigrations(first);
    await saveTrackerState(first, USER_ID, sim.state);
    await first.closeAsync();

    const reopened = await temp.driver.open("tracker.db");
    await runMigrations(reopened);
    const restored = await loadTrackerState(reopened, USER_ID);
    assert.deepEqual(restored, sim.state);
    assert.ok(restored);

    sim.state = restored;
    sim.advance(DWELL - 25);
    const unlocked = ofType(sim.tick(), "DWELL_UNLOCKED");
    assert.deepEqual(unlocked.map((e) => e.pinId).sort(), [doctorPin, chemistPin].sort(), "the dwell kept counting from before the kill");
    assert.equal(sim.state.pins[doctorPin]?.watermark?.accuracyM, 9);
  });

  it("keeps one row per user, overwrites it in place and can be cleared", async () => {
    const db = await freshDb();
    const { sim } = midVisit();
    await saveTrackerState(db, USER_ID, sim.state);
    sim.advance(30);
    sim.tick();
    await saveTrackerState(db, USER_ID, sim.state);
    assert.equal((await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM tracker_state", []))?.n, 1);
    assert.equal((await loadTrackerState(db, USER_ID))?.clock.elapsedMs, sim.state.clock.elapsedMs);
    assert.equal(await loadTrackerState(db, "someone-else"), null, "never serves another user's route");

    await clearTrackerState(db, USER_ID);
    assert.equal(await loadTrackerState(db, USER_ID), null);
  });

  it("treats a corrupt, foreign-shaped or older-version row as no state instead of throwing", async () => {
    const db = await freshDb();
    const { sim } = midVisit();
    await saveTrackerState(db, USER_ID, sim.state);
    await db.runAsync("UPDATE tracker_state SET state_json = '{not json'", []);
    assert.equal(await loadTrackerState(db, USER_ID), null);
    await db.runAsync("UPDATE tracker_state SET state_json = '{\"version\":1}'", []);
    assert.equal(await loadTrackerState(db, USER_ID), null);
    await saveTrackerState(db, USER_ID, sim.state);
    await db.runAsync("UPDATE tracker_state SET state_version = 0", []);
    assert.equal(await loadTrackerState(db, USER_ID), null);
  });

  it("refuses to persist a state that fails validation", async () => {
    const db = await freshDb();
    const { sim } = midVisit();
    await assert.rejects(saveTrackerState(db, USER_ID, { ...sim.state, routePlanId: "not-a-uuid" }));
  });
});

describe("tracker events → offline outbox", () => {
  it("maps alerts, diverts and pings to valid sync items; RED_ALERT stays UI-only", async () => {
    const db = await freshDb();
    const doctor = doctorAt(BASE);
    const chemist = chemistAt(north(120));
    const later = doctorAt(north(5000));
    const sim = createTrackerSim(plan([stop(1, [doctor, chemist]), stop(2, [later])]));
    sim.ping(north(10));
    sim.advance(DWELL);
    sim.tick();
    sim.resolve(doctor.id, "ON_SITE");
    sim.ping(north(-400));
    sim.advance(DEFAULT_TRACKER_CONFIG.leaveDurationSec);
    sim.tick();
    sim.end();

    const ids = await enqueueTrackerEvents(db, sim.events, clock);
    const items = (await peekOutboxBatch(db)).map(toSyncItem);
    assert.equal(ids.length, items.length);
    assert.deepEqual(items.map((item) => item.event_type).sort(), ["EOD_AUTO_DIVERT", "LEFT_WITHOUT_SUBMIT", "LOCATION_PING", "LOCATION_PING", "ROUTE_ENDED"]);
    assert.equal(ofType(sim.events, "RED_ALERT").length, 1);

    const left = items.find((item) => item.event_type === "LEFT_WITHOUT_SUBMIT");
    assert.ok(left?.event_type === "LEFT_WITHOUT_SUBMIT");
    assert.equal(left.payload.route_stop_target_id, chemist.id);
    assert.equal(left.payload.distance_meters, 520);
    assert.equal(left.payload.departure_fix?.accuracy_meters, 8);
    const ping = items.find((item) => item.event_type === "LOCATION_PING");
    assert.ok(ping?.event_type === "LOCATION_PING");
    assert.equal(ping.payload.route_plan_id, sim.state.routePlanId);
    assert.equal(ping.payload.platform, "ANDROID");
    const rows = await db.getAllAsync<{ event_type: keyof typeof SYNC_EVENT_PRIORITY; priority: number }>(
      "SELECT event_type, priority FROM local_outbox_queue",
      [],
    );
    for (const row of rows) assert.equal(row.priority, SYNC_EVENT_PRIORITY[row.event_type]);
  });

  it("maps YELLOW_ALERT and MR_DIVERTED payloads", () => {
    const at = Date.parse("2026-12-14T05:00:00.000Z");
    const yellow: TrackerEvent = {
      type: "YELLOW_ALERT",
      atMs: at,
      stopId: newUuid(),
      pinId: "FRONT_DOOR:x",
      entityId: newUuid(),
      grayZoneStartedAtMs: at - 30 * 60_000,
      distanceM: 123.456,
      fix: { lat: 19.1, lng: 72.85, accuracyM: 12 },
    };
    assert.deepEqual(trackerEventToOutboxItem(yellow), {
      event_type: "YELLOW_ALERT",
      occurred_at: "2026-12-14T05:00:00.000Z",
      payload: {
        route_stop_target_id: yellow.entityId,
        gray_zone_started_at: "2026-12-14T04:30:00.000Z",
        distance_meters: 123.5,
        fix: { latitude: 19.1, longitude: 72.85, accuracy_meters: 12 },
      },
    });
    const entityId = newUuid();
    assert.deepEqual(trackerEventToOutboxItem({ type: "MR_DIVERTED", atMs: at, stopId: newUuid(), entityId, reason: "Clinic shut" })?.payload, {
      route_stop_target_id: entityId,
      divert_reason: "Clinic shut",
    });
    assert.equal(trackerEventToOutboxItem({ type: "STOP_ARMED", atMs: at, stopId: newUuid() }), null);
  });

  it("validates AD_HOC_STOP_ADDED / ROUTE_ENDED against the shared contract: trimmed >= 5-character note, device target ids, priorities", async () => {
    const db = await freshDb();
    const at = Date.parse("2026-12-14T05:00:00.000Z");
    const routePlanId = newUuid();
    const ended = (eodNote: string): TrackerEvent => ({ type: "ROUTE_ENDED", atMs: at, routePlanId, eodNote });
    const adHoc: TrackerEvent = {
      type: "AD_HOC_STOP_ADDED",
      atMs: at,
      routePlanId,
      stopId: newUuid(),
      targets: [{ targetId: newUuid(), targetType: "DOCTOR", subjectId: newUuid(), isLinkedChemist: false }],
    };

    const parsedNote = SyncItemSchema.parse({ client_uuid: newUuid(), ...trackerEventToOutboxItem(ended("  Five! "))! });
    assert.ok(parsedNote.event_type === "ROUTE_ENDED");
    assert.equal(parsedNote.payload.eod_note, "Five!", "the shared schema trims the note");
    for (const short of ["", "abcd", "   ab  "]) {
      assert.equal(SyncItemSchema.safeParse({ client_uuid: newUuid(), ...trackerEventToOutboxItem(ended(short))! }).success, false, JSON.stringify(short));
    }
    assert.equal(EOD_NOTE_TOO_SHORT_MESSAGE, "Please write at least 5 characters about your day before ending your route.");
    const missingIds = trackerEventToOutboxItem(adHoc)!;
    const withoutTargetIds = { ...missingIds, payload: { ...missingIds.payload, targets: [{ target_type: "DOCTOR", doctor_id: newUuid() }] } };
    assert.equal(SyncItemSchema.safeParse({ client_uuid: newUuid(), ...withoutTargetIds }).success, false, "offline ad-hoc targets need device ids");

    await enqueueTrackerEvents(db, [ended("End of a long day."), adHoc], clock);
    const rows = await peekOutboxBatch(db);
    assert.deepEqual(rows.map((row) => [row.event_type, row.priority]), [["AD_HOC_STOP_ADDED", 1], ["ROUTE_ENDED", 2]]);
  });

  it("commits outbox rows and state together, and rolls both back on failure", async () => {
    const db = await freshDb();
    const { sim } = midVisit();
    const ids = await commitTrackerStep(db, USER_ID, { nextState: sim.state, events: sim.events }, clock);
    assert.equal(await outboxCount(db), ids.length);
    assert.deepEqual(await loadTrackerState(db, USER_ID), sim.state);

    const before = await outboxCount(db);
    const pingEvent = sim.events.find((event) => event.type === "LOCATION_PING");
    assert.ok(pingEvent);
    await assert.rejects(commitTrackerStep(db, USER_ID, { nextState: { ...sim.state, routePlanId: "bad" }, events: [pingEvent] }, clock));
    assert.equal(await outboxCount(db), before, "the ping row rolled back with the failed state write");
    assert.deepEqual(await loadTrackerState(db, USER_ID), sim.state);
  });
});

describe("cached system_settings", () => {
  it("falls back to the defaults, then reads the cached tracking settings", async () => {
    const db = await freshDb();
    assert.deepEqual(await loadTrackerConfig(db), DEFAULT_TRACKER_CONFIG);
    await saveTrackingSettings(db, [
      { key: "arrival_radius_ios_m", value: 180, description: "", updated_at: "2026-12-01T00:00:00.000Z" },
      { key: "leave_dwell_sec", value: 90, description: "", updated_at: "2026-12-01T00:00:00.000Z" },
      { key: "heartbeat_android_min", value: 5, description: "", updated_at: "2026-12-01T00:00:00.000Z" },
    ]);
    const config = await loadTrackerConfig(db);
    assert.equal(config.arrivalRadiusIosM, 180);
    assert.equal(config.leaveDurationSec, 90);
    assert.equal(config.doorstepRadiusM, DEFAULT_TRACKER_CONFIG.doorstepRadiusM);
  });
});
