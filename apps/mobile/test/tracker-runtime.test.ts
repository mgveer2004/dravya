import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { RouteTarget } from "../src/api/read-models";
import { DEFAULT_TRACKER_CONFIG } from "../src/features/tracker/config";
import { processLocationPing, TrackerInputError } from "../src/features/tracker/engine";
import { toLocationPing } from "../src/features/tracker/location-fix";
import { heartbeatToOutboxItem } from "../src/features/tracker/outbox-mappers";
import { LOCATION_REQUIRED_MESSAGE, routeCutoffMs } from "../src/features/tracker/runtime";
import { runSniperPingForEntity } from "../src/features/tracker/sniper-runner";
import { runMigrations } from "../src/storage/database";
import { peekOutboxBatch, toSyncItem } from "../src/storage/outbox";
import { loadTrackerState } from "../src/storage/tracker-state";
import { createTempSqliteDriver } from "./support/fakes";
import { plan, stop, USER_ID } from "./support/home-fixtures";
import { adHocSubject, AREA_ID, BASE, chemistAt, createTrackerSim, DAY_NOTE, doctorAt, north, OTHER_AREA_ID, typesOf } from "./support/tracker-fixtures";
import { countOf, createFakeClock, createRuntimeHarness, drain, freshTrackerDb, outboxTypes } from "./support/tracker-hardware";

const DWELL = DEFAULT_TRACKER_CONFIG.doorstepDwellSec;
const ANDROID_HEARTBEAT_MS = DEFAULT_TRACKER_CONFIG.heartbeatAndroidMin * 60_000;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const pinIdOf = (target: RouteTarget) => (target.chemist_id ? `CHEMIST:${target.chemist_id}` : `FRONT_DOOR:${target.doctor_id}`);

/** Stop 1: one Front Door doctor. Stop 2, 3 km away: a linked doctor + chemist pair (two pins, one stop). */
function twoStopRoute() {
  const doctor = doctorAt(BASE);
  const doctor2 = doctorAt(north(3000), "FRONT_DOOR", "Dr. Iyer");
  const chemist2 = chemistAt(north(3030));
  return { routePlan: plan([stop(1, [doctor]), stop(2, [doctor2, chemist2])]), doctor, doctor2, chemist2 };
}

describe("Start Route permission gate", () => {
  for (const [label, permissions] of [
    ["background location denied", { servicesEnabled: true, foreground: true, background: false }],
    ["foreground location denied", { servicesEnabled: true, foreground: false, background: false }],
    ["location services switched off", { servicesEnabled: false, foreground: true, background: true }],
  ] as const) {
    it(`blocks with the Master Guide message when ${label}, and starts nothing`, async () => {
      const h = await createRuntimeHarness();
      h.location.permissions = { ...permissions };
      const result = await h.runtime.startRoute(twoStopRoute().routePlan);

      assert.deepEqual(result, { ok: false, code: "LOCATION_REQUIRED", message: LOCATION_REQUIRED_MESSAGE });
      assert.equal(LOCATION_REQUIRED_MESSAGE, "Location access is strictly required for field duty. Please enable it in Settings to continue.");
      assert.deepEqual(h.location.armHistory, [], "zero geofences armed");
      assert.equal(h.location.continuous, null);
      assert.equal(h.background.registeredIntervalMin, null);
      assert.equal(h.timers.active.size, 0);
      assert.equal(await loadTrackerState(h.db, USER_ID), null);
      assert.deepEqual(await outboxTypes(h.db), []);
    });
  }
});

describe("Start Route arms only the active stop", () => {
  it("Android: arms Stop 1's single pin at 120m, starts 20m tracking, the 5-minute timer and the 15-minute safety net", async () => {
    const { routePlan, doctor } = twoStopRoute();
    const h = await createRuntimeHarness({ platform: "ANDROID" });
    assert.deepEqual(await h.runtime.startRoute(routePlan), { ok: true, resumed: false });

    assert.deepEqual(h.location.armed, [{ identifier: pinIdOf(doctor), latitude: BASE.lat, longitude: BASE.lng, radiusM: 120 }]);
    assert.deepEqual(h.runtime.getSnapshot().armedPinIds, [pinIdOf(doctor)]);
    assert.deepEqual(h.location.continuous, { distanceFilterM: 20 });
    assert.equal(h.background.registeredIntervalMin, 15);
    assert.deepEqual([...h.timers.active.values()].map((timer) => timer.ms), [ANDROID_HEARTBEAT_MS]);
    assert.equal(h.runtime.getSnapshot().state?.status, "TRACKING");
  });

  it("iPhone: arms both pins of a linked doctor + chemist first stop at 200m; no in-app timer, 15-minute background heartbeat", async () => {
    const doctor = doctorAt(BASE);
    const chemist = chemistAt(north(30));
    const later = doctorAt(north(4000));
    const h = await createRuntimeHarness({ platform: "IOS" });
    await h.runtime.startRoute(plan([stop(1, [doctor, chemist]), stop(2, [later])]));

    assert.deepEqual(
      h.location.armed.map((region) => [region.identifier, region.radiusM]),
      [
        [pinIdOf(doctor), 200],
        [pinIdOf(chemist), 200],
      ],
    );
    assert.equal(h.timers.active.size, 0);
    assert.equal(h.background.registeredIntervalMin, DEFAULT_TRACKER_CONFIG.heartbeatIosMin);
  });

  it("tapping Start Route again resumes the open route instead of resetting its clocks", async () => {
    const { routePlan, doctor } = twoStopRoute();
    const h = await createRuntimeHarness();
    await h.runtime.startRoute(routePlan);
    await h.runtime.handleLocationPing(h.clock.fix(north(10)));

    assert.deepEqual(await h.runtime.startRoute(routePlan), { ok: true, resumed: true });
    const state = (await h.runtime.readTracking()).state;
    assert.equal(state?.stops[0]?.status, "ARRIVED");
    assert.ok(state?.pins[pinIdOf(doctor)]?.dwellStartedAt, "the doorstep dwell kept its start");
    assert.equal(countOf(await outboxTypes(h.db), "ROUTE_START"), 1, "resume does not queue a second start");
  });

  it("queues ROUTE_START with the start GPS in the same commit that flips the tracker to TRACKING", async () => {
    const { routePlan } = twoStopRoute();
    const h = await createRuntimeHarness();
    const fix = h.clock.fix(BASE, { accuracyM: 9 });
    h.location.lowPowerFix = fix;

    assert.deepEqual(await h.runtime.startRoute(routePlan), { ok: true, resumed: false });

    const state = (await h.runtime.readTracking()).state;
    assert.equal(state?.status, "TRACKING");
    const items = (await peekOutboxBatch(h.db)).map(toSyncItem);
    assert.equal(items.length, 1);
    const start = items[0];
    assert.ok(start?.event_type === "ROUTE_START");
    assert.equal(start.payload.route_plan_id, routePlan.id);
    assert.equal(start.payload.started_at, new Date(h.clock.wallMs).toISOString());
    assert.equal(start.payload.platform, "ANDROID");
    assert.deepEqual(start.payload.start_fix, { latitude: fix.lat, longitude: fix.lng, accuracy_meters: 9 });
    assert.equal(start.occurred_at, start.payload.started_at);
  });
});

describe("single-stop geofence sync", () => {
  it("finishing Stop 1 disarms it and arms ONLY Stop 2's doctor + chemist pins; a divert of the last stop disarms everything", async () => {
    const { routePlan, doctor, doctor2, chemist2 } = twoStopRoute();
    const h = await createRuntimeHarness({ online: true });
    await h.runtime.startRoute(routePlan);

    await h.runtime.handleLocationPing(h.clock.fix(north(10)));
    h.clock.advance(DWELL);
    await h.runtime.handleClockTick();
    assert.ok(typesOf(h.runtime.getSnapshot().lastEvents).includes("DWELL_UNLOCKED"));

    h.location.immediateFix = h.clock.fix(north(12), { accuracyM: 6 });
    const sniper = await runSniperPingForEntity(h.runtime, pinIdOf(doctor), doctor.id);
    assert.equal(sniper.evaluation.mode, "ON_SITE");
    assert.equal(h.location.watchers.size, 0, "the Sniper Ping released the GPS listener");
    assert.ok(sniper.evaluation.allowed);
    await h.runtime.submitEntityResolution(doctor.id, sniper.evaluation.mode);

    assert.deepEqual(
      h.location.armed.map((region) => [region.identifier, region.radiusM]),
      [
        [pinIdOf(doctor2), 120],
        [pinIdOf(chemist2), 120],
      ],
    );
    assert.deepEqual(h.location.armHistory, [[pinIdOf(doctor)], [pinIdOf(doctor2), pinIdOf(chemist2)]]);

    await h.runtime.divertStop("Clinic closed for renovation");
    assert.deepEqual(h.location.armed, [], "no unresolved stop is left to arm");
    assert.deepEqual(h.runtime.getSnapshot().armedPinIds, []);
    const types = await outboxTypes(h.db);
    assert.equal(countOf(types, "MR_DIVERTED"), 2);
    await drain();
    assert.ok(h.flushes.count >= 1, "a divert is flushed straight away when online");
  });

  it("a geofence wake-up feeds a fresh fix (arrival); an event for a stale region only re-arms the active stop", async () => {
    const { routePlan, doctor } = twoStopRoute();
    const h = await createRuntimeHarness();
    await h.runtime.startRoute(routePlan);

    await h.runtime.handleGeofenceEvent("FRONT_DOOR:no-longer-active");
    assert.equal((await h.runtime.readTracking()).state?.stops[0]?.status, "PLANNED");
    assert.equal(h.location.armHistory.length, 2);
    assert.deepEqual(h.location.armed.map((region) => region.identifier), [pinIdOf(doctor)]);

    h.location.currentFix = h.clock.fix(north(100), { accuracyM: 15 });
    await h.runtime.handleGeofenceEvent(pinIdOf(doctor));
    assert.deepEqual(typesOf(h.runtime.getSnapshot().lastEvents), ["LOCATION_PING", "ARRIVED"]);
    assert.equal(h.location.calls.currentFix, 2);
  });
});

describe("route heartbeat", () => {
  it("reads only the cached / low-power fix, attaches battery + network, unlocks an indoor 60s dwell and queues LOCATION_HEARTBEAT", async () => {
    const { routePlan, doctor } = twoStopRoute();
    const h = await createRuntimeHarness({ online: false });
    await h.runtime.startRoute(routePlan);
    await h.runtime.handleLocationPing(h.clock.fix(north(10)));

    h.clock.advance(DWELL);
    h.location.lowPowerFix = h.clock.fix(north(14), { accuracyM: 45 });
    h.telemetry.battery = 64;
    const result = await h.runtime.handleHeartbeat();

    assert.equal(result.status, "SENT");
    assert.equal(result.flush, null, "offline: nothing to flush");
    assert.deepEqual(
      { lowPower: h.location.calls.lowPower, currentFix: h.location.calls.currentFix, watch: h.location.calls.watch },
      { lowPower: 2, currentFix: 0, watch: 0 },
      "never a high-accuracy GPS search",
    );
    const state = h.runtime.getSnapshot().state;
    assert.ok(typesOf(h.runtime.getSnapshot().lastEvents).includes("DWELL_UNLOCKED"));
    assert.equal(state?.pins[pinIdOf(doctor)]?.dwellUnlocked, true);
    assert.equal(state?.lastFix?.lat, north(10).lat, "the coarse heartbeat point never moves the engine");

    const heartbeat = (await peekOutboxBatch(h.db)).map(toSyncItem).find((item) => item.event_type === "LOCATION_HEARTBEAT");
    assert.ok(heartbeat?.event_type === "LOCATION_HEARTBEAT");
    assert.deepEqual(heartbeat.payload, {
      route_plan_id: routePlan.id,
      latitude: north(14).lat,
      longitude: north(14).lng,
      accuracy_meters: 45,
      battery_percent: 64,
      network_status: "OFFLINE",
      platform: "ANDROID",
    });
    assert.equal(heartbeat.occurred_at, new Date(h.clock.wallMs).toISOString());
  });

  it("the Android 5-minute timer runs the heartbeat and flushes when online", async () => {
    const h = await createRuntimeHarness({ online: true });
    await h.runtime.startRoute(twoStopRoute().routePlan);
    h.location.lowPowerFix = h.clock.fix(north(-900), { accuracyM: 60 });
    h.clock.advance(300);

    h.timers.fireAll();
    await drain();
    assert.deepEqual(await outboxTypes(h.db), ["ROUTE_START", "LOCATION_HEARTBEAT"]);
    assert.equal(h.flushes.count, 2);
  });

  it("indoors with no OS fix, falls back to the route's last recorded fix so the live-map dot never goes falsely Stale", async () => {
    const h = await createRuntimeHarness({ online: false });
    await h.runtime.startRoute(twoStopRoute().routePlan);
    const lastPing = h.clock.fix(north(10), { accuracyM: 12 });
    await h.runtime.handleLocationPing(lastPing);

    h.clock.advance(300);
    h.telemetry.battery = 41;
    assert.equal(h.location.lowPowerFix, null);
    assert.equal((await h.runtime.handleHeartbeat()).status, "SENT");
    h.location.lowPowerFix = h.clock.fix(north(500), { mocked: true });
    assert.equal((await h.runtime.handleHeartbeat()).status, "SENT", "a mocked OS fix is replaced by the engine's last fix too");

    const heartbeats = (await peekOutboxBatch(h.db)).map(toSyncItem).filter((item) => item.event_type === "LOCATION_HEARTBEAT");
    assert.equal(heartbeats.length, 2);
    for (const heartbeat of heartbeats) {
      assert.ok(heartbeat.event_type === "LOCATION_HEARTBEAT");
      assert.deepEqual(heartbeat.payload, {
        route_plan_id: h.runtime.getSnapshot().state?.routePlanId,
        latitude: lastPing.lat,
        longitude: lastPing.lng,
        accuracy_meters: 12,
        battery_percent: 41,
        network_status: "OFFLINE",
        platform: "ANDROID",
      });
      assert.equal(heartbeat.occurred_at, new Date(lastPing.timestampMs).toISOString(), "stamped with the real fix time, never invented");
    }
  });

  it("skips the heartbeat row only while the route has never recorded a coordinate (the clocks still run)", async () => {
    const h = await createRuntimeHarness();
    await h.runtime.startRoute(twoStopRoute().routePlan);
    assert.equal((await h.runtime.handleHeartbeat()).status, "NO_FIX");
    h.location.lowPowerFix = h.clock.fix(north(5), { mocked: true });
    assert.equal((await h.runtime.handleHeartbeat()).status, "NO_FIX");
    assert.deepEqual(await outboxTypes(h.db), ["ROUTE_START"]);
  });

  it("with no open route the heartbeat tears every sensor down", async () => {
    const h = await createRuntimeHarness();
    h.location.continuous = { distanceFilterM: 20 };
    h.background.registeredIntervalMin = 15;
    assert.equal((await h.runtime.handleHeartbeat()).status, "NO_ROUTE");
    assert.equal(h.location.continuous, null);
    assert.equal(h.background.registeredIntervalMin, null);
  });
});

describe("serialized execution queue", () => {
  it("concurrent pings, heartbeats and ticks commit one at a time without losing state or duplicating rows", async () => {
    const h = await createRuntimeHarness();
    await h.runtime.startRoute(twoStopRoute().routePlan);
    h.clock.advance(30);
    h.location.lowPowerFix = h.clock.fix(north(-2000), { accuracyM: 40 });
    const pings = [2500, 2300, 2100, 1900, 1700].map((meters) => h.clock.fix(north(-meters)));

    await Promise.all([
      h.runtime.handleLocationPing(pings[0]!),
      h.runtime.handleHeartbeat(),
      h.runtime.handleLocationPing(pings[1]!),
      h.runtime.handleClockTick(),
      h.runtime.handleLocationPing(pings[2]!),
      h.runtime.handleHeartbeat(),
      h.runtime.handleLocationPing(pings[3]!),
      h.runtime.handleLocationPing(pings[4]!),
    ]);

    const types = await outboxTypes(h.db);
    assert.equal(types.length, 8);
    assert.equal(countOf(types, "ROUTE_START"), 1);
    assert.equal(countOf(types, "LOCATION_PING"), 5);
    assert.equal(countOf(types, "LOCATION_HEARTBEAT"), 2);
    const state = (await h.runtime.readTracking()).state;
    assert.equal(state?.lastFix?.lat, pings[4]!.lat, "pings are applied in the order they were queued");
    assert.equal(state?.clock.elapsedMs, 30_000);
    assert.deepEqual(h.runtime.getSnapshot().state, state);
  });

  it("a batched location-task delivery is applied oldest first and committed once", async () => {
    const h = await createRuntimeHarness();
    await h.runtime.startRoute(twoStopRoute().routePlan);
    const first = h.clock.fix(north(500));
    h.clock.advance(5);
    const second = h.clock.fix(north(100));
    await h.runtime.handleLocationPings([second, first]);
    assert.equal(h.runtime.getSnapshot().state?.lastFix?.lat, north(100).lat);
    assert.deepEqual(typesOf(h.runtime.getSnapshot().lastEvents), ["LOCATION_PING", "LOCATION_PING", "ARRIVED"]);
  });
});

describe("reboot / relaunch recovery", () => {
  it("re-registers 20m tracking, the active stop's geofence and the heartbeat, and catches the clocks up across the restart", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const { routePlan, doctor } = twoStopRoute();
    const clock = createFakeClock();

    const firstDb = await temp.driver.open("tracker.db");
    await runMigrations(firstDb);
    const before = await createRuntimeHarness({ db: firstDb, clock });
    await before.runtime.startRoute(routePlan);
    await before.runtime.handleLocationPing(clock.fix(north(10)));
    await firstDb.closeAsync();

    clock.advance(90);
    clock.restartProcess();
    const reopened = await temp.driver.open("tracker.db");
    await runMigrations(reopened);
    const after = await createRuntimeHarness({ db: reopened, clock });
    assert.deepEqual(await after.runtime.restoreActiveRouteIfNeeded(), { status: "RESTORED" });

    assert.deepEqual(after.location.continuous, { distanceFilterM: 20 });
    assert.deepEqual(after.location.armed.map((region) => [region.identifier, region.radiusM]), [[pinIdOf(doctor), 120]]);
    assert.equal(after.background.registeredIntervalMin, 15);
    assert.equal(after.timers.active.size, 1);
    assert.equal(after.location.calls.requestPermissions, 0, "recovery never prompts");
    assert.ok(typesOf(after.runtime.getSnapshot().lastEvents).includes("DWELL_UNLOCKED"), "the dwell counted the time across the reboot");
  });

  it("stays blocked (and starts nothing) when location was revoked while the app was closed", async () => {
    const db = await freshTrackerDb();
    const before = await createRuntimeHarness({ db });
    await before.runtime.startRoute(twoStopRoute().routePlan);

    const after = await createRuntimeHarness({ db, clock: before.clock });
    after.location.permissions = { servicesEnabled: true, foreground: true, background: false };
    assert.deepEqual(await after.runtime.restoreActiveRouteIfNeeded(), { status: "BLOCKED", message: LOCATION_REQUIRED_MESSAGE });
    assert.equal(after.location.continuous, null);
    assert.deepEqual(after.location.armHistory, []);
    assert.equal(after.runtime.getSnapshot().state?.status, "TRACKING", "the route itself is kept for when access returns");
  });

  it("with no open route, or one left open past the 11:30 PM IST cutoff, nothing is re-armed and the stale route is dropped", async () => {
    const empty = await createRuntimeHarness();
    assert.deepEqual(await empty.runtime.restoreActiveRouteIfNeeded(), { status: "NO_ROUTE" });
    assert.equal(empty.location.continuous, null);

    const db = await freshTrackerDb();
    const before = await createRuntimeHarness({ db });
    await before.runtime.startRoute(twoStopRoute().routePlan);
    const startedAt = before.clock.wallMs;
    assert.equal(new Date(routeCutoffMs(startedAt)).toISOString(), "2026-12-14T18:00:00.000Z");

    before.clock.advance((routeCutoffMs(startedAt) - startedAt) / 1000);
    const after = await createRuntimeHarness({ db, clock: before.clock });
    assert.deepEqual(await after.runtime.restoreActiveRouteIfNeeded(), { status: "NO_ROUTE" });
    assert.equal(await loadTrackerState(db, USER_ID), null);
    assert.equal(after.location.continuous, null);
    assert.deepEqual(after.location.armHistory, []);
  });
});

describe("stationary breadcrumbs on the runtime (offline)", () => {
  it("10 minutes of 2 s indoor jitter from the 20m task commits one LOCATION_PING row, not 300", async () => {
    const { routePlan } = twoStopRoute();
    const h = await createRuntimeHarness({ online: false });
    await h.runtime.startRoute(routePlan);
    const desk = north(-1500);
    const before = countOf(await outboxTypes(h.db), "LOCATION_PING");
    for (let i = 0; i < 300; i += 1) {
      h.clock.advance(2);
      const drift = (i % 5) * 9 - 18;
      await h.runtime.handleLocationPings([h.clock.fix(north(drift, desk), { accuracyM: 30 + (i % 3) * 10 })]);
    }
    await drain();
    assert.equal(countOf(await outboxTypes(h.db), "LOCATION_PING") - before, 1);
    assert.equal((await h.runtime.readTracking()).state?.lastFix?.timestampMs, h.clock.fix(desk).timestampMs, "the engine still saw every fix");
  });
});

describe("End Route", () => {
  it("stops tracking, geofences and both heartbeats, closes every unfinished entity as EOD_AUTO_DIVERT with zero Red Alerts, and flushes", async () => {
    const { routePlan } = twoStopRoute();
    const h = await createRuntimeHarness({ online: true });
    await h.runtime.startRoute(routePlan);
    await h.runtime.handleLocationPing(h.clock.fix(north(10)));
    h.clock.advance(20);
    await h.runtime.handleLocationPing(h.clock.fix(north(-400)));
    assert.ok((await h.runtime.readTracking()).state?.pins[pinIdOf(routePlan.stops[0]!.targets[0]!)]?.redStartedAt, "red clock running");

    await h.runtime.endRoute(DAY_NOTE);
    h.clock.advance(DEFAULT_TRACKER_CONFIG.leaveDurationSec * 2);
    await h.runtime.handleClockTick();
    await h.runtime.handleLocationPing(h.clock.fix(north(-900)));
    await drain();

    const state = (await h.runtime.readTracking()).state;
    assert.equal(state?.status, "ENDED");
    assert.ok(state?.stops.every((s) => s.entities.every((entity) => entity.outcome === "EOD_AUTO_DIVERT")));
    const types = await outboxTypes(h.db);
    assert.equal(countOf(types, "EOD_AUTO_DIVERT"), 3);
    assert.equal(countOf(types, "LEFT_WITHOUT_SUBMIT"), 0);
    assert.equal(countOf(types, "LOCATION_PING"), 2, "pings after End Route are ignored");

    assert.equal(h.location.continuous, null);
    assert.deepEqual(h.location.armed, []);
    assert.equal(h.background.registeredIntervalMin, null);
    assert.equal(h.timers.active.size, 0);
    assert.equal(h.flushes.count, 2);

    assert.deepEqual(await h.runtime.startRoute(routePlan), { ok: false, code: "ROUTE_ALREADY_ENDED", message: "Today's route has already ended." });
  });

  it("notifies subscribers on every transition so the UI never needs its own timers", async () => {
    const h = await createRuntimeHarness();
    const seen: (string | undefined)[] = [];
    const unsubscribe = h.runtime.subscribe(() => seen.push(h.runtime.getSnapshot().state?.status));
    await h.runtime.startRoute(twoStopRoute().routePlan);
    await h.runtime.endRoute(DAY_NOTE);
    unsubscribe();
    await h.runtime.handleClockTick();
    assert.deepEqual(seen.slice(0, 2), ["TRACKING", "ENDED"]);
    assert.equal(seen.at(-1), "ENDED");
  });
});

const armedIds = (h: { location: { armed: readonly { identifier: string }[] } }) => h.location.armed.map((region) => region.identifier);

const rejectsCode = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (err: unknown) => err instanceof TrackerInputError && err.code === code);

/** Three Front Door doctors 3 km apart. */
function threeStopRoute() {
  const doctors = [doctorAt(BASE), doctorAt(north(3000), "FRONT_DOOR", "Dr. Iyer"), doctorAt(north(6000), "FRONT_DOOR", "Dr. Rao")];
  return { routePlan: plan(doctors.map((doctor, index) => stop(index + 1, [doctor]))), doctors };
}

describe("GO (selectActiveStop) on the runtime", () => {
  it("re-arms ONLY the chosen stop's geofences, and is refused while ARRIVED without touching them", async () => {
    const { routePlan, doctor, doctor2, chemist2 } = twoStopRoute();
    const h = await createRuntimeHarness();
    await h.runtime.startRoute(routePlan);
    assert.deepEqual(h.location.armed.map((region) => region.identifier), [pinIdOf(doctor)]);

    await h.runtime.selectActiveStop(routePlan.stops[1]!.id);
    assert.deepEqual(h.location.armed.map((region) => region.identifier), [pinIdOf(doctor2), pinIdOf(chemist2)]);
    assert.deepEqual(h.runtime.getSnapshot().armedPinIds, [pinIdOf(doctor2), pinIdOf(chemist2)]);
    assert.equal((await h.runtime.readTracking()).state?.activeStopId, routePlan.stops[1]!.id, "committed to SQLite");

    await h.runtime.handleLocationPing(h.clock.fix(north(3000)));
    const history = h.location.armHistory.length;
    await rejectsCode(h.runtime.selectActiveStop(routePlan.stops[0]!.id), "CANNOT_SWITCH_WHILE_ARRIVED");
    assert.equal(h.location.armHistory.length, history);
    assert.equal((await h.runtime.readTracking()).state?.activeStopId, routePlan.stops[1]!.id);
  });

  it("diverting the last stop disarms every geofence but keeps tracking; GO on a diverted stop reopens and re-arms it", async () => {
    const { routePlan, doctors } = threeStopRoute();
    const h = await createRuntimeHarness();
    await h.runtime.startRoute(routePlan);

    await h.runtime.divertStop("Clinic closed", routePlan.stops[2]!.id);
    assert.deepEqual(h.location.armed.map((region) => region.identifier), [pinIdOf(doctors[2]!)], "Stop 2 is skipped, not diverted");
    await h.runtime.divertStop("Doctor on leave");
    await h.runtime.divertStop("Road blocked");
    assert.deepEqual(h.location.armed, []);
    assert.deepEqual(h.runtime.getSnapshot().armedPinIds, []);
    const state = (await h.runtime.readTracking()).state;
    assert.equal(state?.status, "TRACKING");
    assert.equal(state?.activeStopId, null);
    assert.deepEqual(h.location.continuous, { distanceFilterM: 20 }, "the route stays open: tracking continues");
    assert.equal(h.timers.active.size, 1);

    await h.runtime.selectActiveStop(routePlan.stops[0]!.id);
    assert.deepEqual(armedIds(h), [pinIdOf(doctors[0]!)]);
    assert.equal(countOf(await outboxTypes(h.db), "MR_DIVERTED"), 3, "reopening queues nothing");
  });
});

describe("ad-hoc stops on the runtime", () => {
  it("commits AD_HOC_STOP_ADDED with device-generated ids, arms it when nothing is armed and flushes when online", async () => {
    const h = await createRuntimeHarness({ online: true });
    const routePlan = plan([stop(1, [doctorAt(BASE)])]);
    await h.runtime.startRoute(routePlan);
    await h.runtime.divertStop("Clinic closed");
    await drain();
    const flushesBefore = h.flushes.count;

    const subject = adHocSubject(north(2000));
    const added = await h.runtime.addAdHocStop({ entity: subject, areaIds: [AREA_ID] });
    assert.equal(added.armed, true);
    assert.deepEqual(h.location.armed.map((region) => region.identifier), [`FRONT_DOOR:${subject.entityId}`]);

    const item = (await peekOutboxBatch(h.db)).map(toSyncItem).find((candidate) => candidate.event_type === "AD_HOC_STOP_ADDED");
    assert.ok(item?.event_type === "AD_HOC_STOP_ADDED");
    const state = (await h.runtime.readTracking()).state;
    const stored = state?.stops.at(-1);
    assert.equal(stored?.isAdHoc, true);
    assert.deepEqual(item.payload, {
      route_plan_id: routePlan.id,
      route_plan_stop_id: added.stopId,
      targets: [{ route_stop_target_id: stored?.entities[0]?.entityId, target_type: "DOCTOR", doctor_id: subject.entityId, is_linked_chemist: false }],
    });
    await drain();
    assert.ok(h.flushes.count > flushesBefore);
  });

  it("rejects PENDING_APPROVAL and out-of-Area entities without writing anything, and never breaks the ARRIVED lock", async () => {
    const { routePlan, doctor } = twoStopRoute();
    const h = await createRuntimeHarness();
    await h.runtime.startRoute(routePlan);
    await rejectsCode(h.runtime.addAdHocStop({ entity: adHocSubject(north(900), { status: "PENDING_APPROVAL" }), areaIds: [AREA_ID] }), "AD_HOC_NOT_ACTIVE");
    await rejectsCode(h.runtime.addAdHocStop({ entity: adHocSubject(north(900), { areaId: OTHER_AREA_ID }), areaIds: [AREA_ID] }), "AD_HOC_OUT_OF_AREA");
    assert.deepEqual(await outboxTypes(h.db), ["ROUTE_START"]);

    await h.runtime.handleLocationPing(h.clock.fix(north(10)));
    const added = await h.runtime.addAdHocStop({ entity: adHocSubject(north(900)), areaIds: [AREA_ID] }, { activateNow: true });
    assert.equal(added.armed, false);
    assert.deepEqual(h.location.armed.map((region) => region.identifier), [pinIdOf(doctor)]);
    assert.equal(countOf(await outboxTypes(h.db), "AD_HOC_STOP_ADDED"), 1);
  });
});

describe("End Route day note on the runtime", () => {
  it("refuses a short note before anything stops; a valid note queues ROUTE_ENDED with the trimmed eod_note and keeps MR_DIVERTED", async () => {
    const { routePlan } = threeStopRoute();
    const h = await createRuntimeHarness({ online: true });
    await h.runtime.startRoute(routePlan);
    await h.runtime.divertStop("Clinic closed");

    await rejectsCode(h.runtime.endRoute("   ab  "), "EOD_NOTE_TOO_SHORT");
    assert.equal((await h.runtime.readTracking()).state?.status, "TRACKING");
    assert.deepEqual(h.location.continuous, { distanceFilterM: 20 });
    assert.notDeepEqual(h.location.armed, []);
    assert.equal(h.background.registeredIntervalMin, 15);
    assert.equal(h.timers.active.size, 1);

    await h.runtime.endRoute("  Covered Andheri West today.  ");
    const state = (await h.runtime.readTracking()).state;
    assert.equal(state?.status, "ENDED");
    assert.equal(state?.eodNote, "Covered Andheri West today.");
    assert.deepEqual(state?.stops.map((s) => s.entities[0]?.outcome), ["MR_DIVERTED", "EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT"]);
    const types = await outboxTypes(h.db);
    assert.deepEqual(types.slice(-3), ["EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT", "ROUTE_ENDED"]);
    const ended = (await peekOutboxBatch(h.db)).map(toSyncItem).find((item) => item.event_type === "ROUTE_ENDED");
    assert.ok(ended?.event_type === "ROUTE_ENDED");
    assert.deepEqual(ended.payload, { route_plan_id: routePlan.id, eod_note: "Covered Andheri West today." });
    assert.equal(h.location.continuous, null);
    assert.deepEqual(h.location.armed, []);
    assert.equal(h.timers.active.size, 0);
  });
});

describe("hardware fix mapping", () => {
  const receipt = { timestampMs: Date.parse("2026-12-14T05:00:10.000Z"), monotonicMs: 900_000 };

  it("keeps the mock flag, accuracy and GNSS time, and places a batched fix earlier on the monotonic timeline", () => {
    const ping = toLocationPing(
      { coords: { latitude: 19.1, longitude: 72.85, accuracy: 7.5 }, timestamp: receipt.timestampMs - 3000, mocked: true },
      receipt,
    );
    assert.deepEqual(ping, { lat: 19.1, lng: 72.85, accuracyM: 7.5, mocked: true, timestampMs: receipt.timestampMs - 3000, monotonicMs: 897_000 });
    const future = toLocationPing({ coords: { latitude: 19.1, longitude: 72.85, accuracy: 5 }, timestamp: receipt.timestampMs + 4000 }, receipt);
    assert.equal(future.monotonicMs, receipt.monotonicMs);
    assert.equal(future.mocked, false);
  });

  it("an unknown accuracy is never trusted by the engine", () => {
    const ping = toLocationPing({ coords: { latitude: 19.1, longitude: 72.85, accuracy: null }, timestamp: receipt.timestampMs }, receipt);
    const sim = createTrackerSim(plan([stop(1, [doctorAt(BASE)])]));
    assert.equal(processLocationPing(sim.state, ping, DEFAULT_TRACKER_CONFIG).events.length, 0);
  });

  it("maps a heartbeat to a valid LOCATION_HEARTBEAT and clamps the battery", () => {
    const item = heartbeatToOutboxItem({
      routePlanId: "00000000-0000-4000-8000-000000000999",
      platform: "IOS",
      fix: { lat: 19.1, lng: 72.85, accuracyM: 123.456, timestampMs: receipt.timestampMs },
      batteryPercent: 100.4,
      online: true,
    });
    assert.deepEqual(item.payload, {
      route_plan_id: "00000000-0000-4000-8000-000000000999",
      latitude: 19.1,
      longitude: 72.85,
      accuracy_meters: 123.5,
      battery_percent: 100,
      network_status: "ONLINE",
      platform: "IOS",
    });
    const unknownBattery = heartbeatToOutboxItem({ routePlanId: "00000000-0000-4000-8000-000000000999", platform: "ANDROID", fix: { lat: 1, lng: 2, accuracyM: 3, timestampMs: 0 }, batteryPercent: null, online: false });
    assert.equal("battery_percent" in unknownBattery.payload, false);
  });
});
