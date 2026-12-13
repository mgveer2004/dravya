import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { RouteTarget } from "../src/api/read-models";
import { resolveHeroModel } from "../src/features/home/hero-model";
import { DEFAULT_TRACKER_CONFIG } from "../src/features/tracker/config";
import { TrackerInputError } from "../src/features/tracker/engine";
import { LOCATION_REQUIRED_MESSAGE } from "../src/features/tracker/runtime";
import { runSniperPingForEntity } from "../src/features/tracker/sniper-runner";
import { runStartNavigation } from "../src/features/tracker/start-navigation";
import { commitVisitResolution } from "../src/features/tracker/submit-visit";
import {
  buildEndRouteSummary,
  buildLiveRouteViewModel,
  buildModalHubViewModel,
  buildStopAdvanceMessage,
  composeReason,
  deriveTrackerFeedback,
  RESOLVED_BADGES,
  routeTrackingStatus,
  SNIPER_MESSAGES,
  sniperOutcomeCopy,
  TRACKER_COPY,
} from "../src/features/tracker/view-models";
import { resolveMrHomeState } from "../src/home/mr-home-state";
import { peekOutboxBatch, toSyncItem } from "../src/storage/outbox";
import { payload, plan, stop, TODAY } from "./support/home-fixtures";
import { BASE, chemistAt, createTrackerSim, DAY_NOTE, doctorAt, MONO0, north, T0 } from "./support/tracker-fixtures";
import { createRuntimeHarness } from "./support/tracker-hardware";

const CONFIG = DEFAULT_TRACKER_CONFIG;
const DWELL = CONFIG.doorstepDwellSec;
const LEAVE_SEC = CONFIG.leaveDurationSec;

/** Wraps the engine simulator and remembers the monotonic "now" a screen would project its countdowns to. */
function simulate(...args: Parameters<typeof createTrackerSim>) {
  const sim = createTrackerSim(...args);
  let elapsedMs = 0;
  return {
    sim,
    advance(seconds: number) {
      sim.advance(seconds);
      elapsedMs += seconds * 1000;
    },
    now: () => MONO0 + elapsedMs,
  };
}

/** Stop 1 at BASE, Stop 2 5 km north, Stop 3 10 km north: one Front Door doctor each. */
function threeStops() {
  const doctors = [doctorAt(BASE, "FRONT_DOOR", "Dr. One"), doctorAt(north(5000), "FRONT_DOOR", "Dr. Two"), doctorAt(north(10_000), "FRONT_DOOR", "Dr. Three")];
  return { doctors, routePlan: plan(doctors.map((doctor, index) => stop(index + 1, [doctor]))) };
}

/** Two MAIN_GATE doctors sharing one hospital gate pin + a linked chemist 90 m away, then a far second stop. */
function hospitalStop() {
  const gateA = doctorAt(BASE, "MAIN_GATE", "Dr. Gate A");
  const gateB = doctorAt(BASE, "MAIN_GATE", "Dr. Gate B");
  const chemist = chemistAt(north(90), "Hospital Pharmacy");
  const later = doctorAt(north(5000), "FRONT_DOOR", "Dr. Later");
  return { gateA, gateB, chemist, later, routePlan: plan([stop(1, [gateA, gateB, chemist]), stop(2, [later])]) };
}

describe("Live Route view-model: Visit Complete gate", () => {
  for (const [platform, radius] of [
    ["ANDROID", 120],
    ["IOS", 200],
  ] as const) {
    it(`${platform}: EN_ROUTE keeps Visit Complete disabled with "Move within ${radius}m to unlock"`, () => {
      const { sim, now } = simulate(threeStops().routePlan, { platform });
      const vm = buildLiveRouteViewModel(sim.state, CONFIG, now());
      assert.equal(vm.phase, "EN_ROUTE");
      assert.equal(vm.visitCompleteEnabled, false);
      assert.equal(vm.visitCompleteLabel, `Move within ${radius}m to unlock`);
      assert.deepEqual(vm.statusPill, { label: "Driving to Stop 1", tone: "info" });
      assert.equal(vm.progressLabel, "Stop 1 of 3");
      assert.equal(vm.divertEnabled, true, "a formal divert is allowed before arrival");
    });
  }

  it("ARRIVED enables Visit Complete and turns the status pill green", () => {
    const { sim, now } = simulate(threeStops().routePlan);
    sim.ping(north(60));
    const vm = buildLiveRouteViewModel(sim.state, CONFIG, now());
    assert.equal(vm.phase, "ARRIVED");
    assert.equal(vm.visitCompleteEnabled, true);
    assert.equal(vm.visitCompleteLabel, "Visit Complete");
    assert.deepEqual(vm.statusPill, { label: "Arrived at Stop 1", tone: "success" });
    assert.equal(vm.activeStop?.arrived, true);
    assert.equal(vm.activeStop?.distanceLabel, "60 m away");
    assert.deepEqual(vm.activeStop?.directions, BASE);
  });
});

describe("Live Route view-model: map pins", () => {
  it("arms only the active stop (with the platform circle); upcoming stops are disarmed and finished stops completed", () => {
    const { doctors, routePlan } = threeStops();
    const { sim, now, advance } = simulate(routePlan);
    sim.ping(north(10));
    advance(DWELL);
    sim.tick();
    sim.resolve(doctors[0]!.id, "ON_SITE");

    const vm = buildLiveRouteViewModel(sim.state, CONFIG, now());
    assert.deepEqual(
      vm.pins.map((pin) => [pin.stopNumber, pin.category, pin.radiusM, pin.tone]),
      [
        [1, "COMPLETED", null, "success"],
        [2, "ACTIVE_ARMED", 120, "brand"],
        [3, "UPCOMING_DISARMED", null, "neutral"],
      ],
    );
    assert.deepEqual(vm.focus, [north(5000)], "the camera frames the armed stop");
    assert.equal(vm.progressLabel, "Stop 2 of 3");
    assert.deepEqual(
      vm.stops.map((row) => [row.number, row.status.label, row.active]),
      [
        [1, "Completed", false],
        [2, "Active", true],
        [3, "Upcoming", false],
      ],
    );
  });

  it("uses the iPhone 200m circle and marks a stop with a left-location visit in danger", () => {
    const { routePlan } = threeStops();
    const { sim, now, advance } = simulate(routePlan, { platform: "IOS" });
    sim.ping(north(20));
    sim.ping(north(300));
    advance(LEAVE_SEC);
    sim.tick();
    const vm = buildLiveRouteViewModel(sim.state, CONFIG, now());
    assert.deepEqual(vm.pins.map((pin) => [pin.category, pin.radiusM, pin.tone]).slice(0, 2), [
      ["COMPLETED", null, "danger"],
      ["ACTIVE_ARMED", 200, "brand"],
    ]);
    assert.deepEqual(vm.stops[0]?.status, { label: "Left location", tone: "danger" });
  });

  it("skips pins without saved coordinates", () => {
    const unpinned = doctorAt(BASE);
    unpinned.latitude = null;
    unpinned.longitude = null;
    const { sim, now } = simulate(plan([stop(1, [unpinned]), stop(2, [doctorAt(north(5000))])]));
    assert.deepEqual(buildLiveRouteViewModel(sim.state, CONFIG, now()).pins.map((pin) => pin.stopNumber), [2]);
  });
});

describe("Live Route view-model: GPS indicator and phases", () => {
  it("Searching before the first fix, `GPS Xm` on a fix, Indoor on a coarse fix or a stale fix at the stop", () => {
    const { sim, now, advance } = simulate(threeStops().routePlan);
    assert.equal(buildLiveRouteViewModel(sim.state, CONFIG, now()).gps.label, "Searching");

    sim.ping(north(2000), { accuracyM: 12 });
    assert.deepEqual(buildLiveRouteViewModel(sim.state, CONFIG, now()).gps, { kind: "FIX", label: "GPS 12m", tone: "success" });
    sim.ping(north(2000), { accuracyM: 35 });
    assert.equal(buildLiveRouteViewModel(sim.state, CONFIG, now()).gps.tone, "warning");
    sim.ping(north(2000), { accuracyM: 150 });
    assert.equal(buildLiveRouteViewModel(sim.state, CONFIG, now()).gps.kind, "INDOOR");

    sim.ping(north(10), { accuracyM: 10 });
    advance(121);
    assert.equal(buildLiveRouteViewModel(sim.state, CONFIG, now()).gps.label, "Indoor", "two silent minutes at the stop");
  });

  it("ALL_STOPS_DONE once nothing is armed, ENDED after End Route", () => {
    const doctor = doctorAt(BASE);
    const { sim, now } = simulate(plan([stop(1, [doctor])]));
    sim.divert("Clinic Closed");
    const done = buildLiveRouteViewModel(sim.state, CONFIG, now());
    assert.equal(done.phase, "ALL_STOPS_DONE");
    assert.deepEqual(done.statusPill, { label: "All Stops Completed", tone: "success" });
    assert.equal(done.activeStop, null);
    assert.equal(done.divertEnabled, false);

    sim.end();
    assert.equal(buildLiveRouteViewModel(sim.state, CONFIG, now()).phase, "ENDED");
  });

  it("shows the Joint Visit chip only on a joint visit day", () => {
    const { routePlan } = threeStops();
    const { sim, now } = simulate(routePlan);
    assert.equal(buildLiveRouteViewModel(sim.state, CONFIG, now(), routePlan).jointVisitDay, false);
    assert.equal(buildLiveRouteViewModel(sim.state, CONFIG, now(), { ...routePlan, is_joint_visit_day: true }).jointVisitDay, true);
  });
});

describe("Modal Hub view-model", () => {
  it("LOCKED rows use the exact door / counter copy with a live distance", () => {
    const { routePlan, gateA, chemist } = hospitalStop();
    const { sim, now } = simulate(routePlan);
    sim.ping(north(-60));
    const hub = buildModalHubViewModel(sim.state, CONFIG, now());
    const byId = new Map(hub.rows.map((row) => [row.entityId, row]));
    assert.equal(sim.state.stops[0]?.status, "ARRIVED");
    assert.equal(byId.get(gateA.id)?.state, "LOCKED");
    assert.equal(byId.get(gateA.id)?.message, "Walk to door to unlock");
    assert.equal(byId.get(gateA.id)?.distanceLabel, "60 m away");
    assert.equal(byId.get(chemist.id)?.state, "LOCKED");
    assert.equal(byId.get(chemist.id)?.message, "Walk to counter to unlock");
    assert.equal(byId.get(chemist.id)?.distanceLabel, "150 m away");
    assert.ok(hub.rows.every((row) => !row.actionsEnabled));
    assert.equal(hub.stopNumber, 1);
    assert.equal(hub.hasUnresolvedEntities, true);
  });

  it("counts the doorstep dwell down from the monotonic clock, without waiting for a tick", () => {
    const { routePlan, gateA } = hospitalStop();
    const { sim, now, advance } = simulate(routePlan);
    sim.ping(north(5));
    advance(15);
    const row = buildModalHubViewModel(sim.state, CONFIG, now()).rows.find((candidate) => candidate.entityId === gateA.id);
    assert.equal(row?.state, "DWELLING");
    assert.equal(row?.remainingSec, 45);
    assert.equal(row?.message, "Standing at doorstep… 45…");
    assert.equal(row?.progress, 0.25);
    assert.equal(row?.actionsEnabled, false);
  });

  it("two MAIN_GATE doctors unlock together on their shared gate while the linked chemist stays locked", () => {
    const { routePlan, gateA, gateB, chemist } = hospitalStop();
    const { sim, now, advance } = simulate(routePlan);
    sim.ping(north(5));
    advance(DWELL);
    sim.tick();
    const byId = new Map(buildModalHubViewModel(sim.state, CONFIG, now()).rows.map((row) => [row.entityId, row]));
    for (const doctor of [gateA, gateB]) {
      assert.equal(byId.get(doctor.id)?.state, "UNLOCKED");
      assert.deepEqual(byId.get(doctor.id)?.badge, { label: "Form Unlocked", tone: "success" });
      assert.equal(byId.get(doctor.id)?.actionsEnabled, true);
    }
    assert.equal(byId.get(chemist.id)?.state, "LOCKED");
    assert.equal(byId.get(chemist.id)?.message, "Walk to counter to unlock");
    assert.equal(byId.get(chemist.id)?.distanceLabel, "85 m away");
  });

  it("shows exact resolved badges and the facility from the plan", () => {
    const { routePlan, gateA, gateB } = hospitalStop();
    (routePlan.stops[0]!.targets[0] as RouteTarget).clinic_name = "City Hospital";
    const { sim, now, advance } = simulate(routePlan);
    sim.ping(north(5));
    advance(DWELL);
    sim.tick();
    sim.resolve(gateA.id, "SUBMITTED_VIA_WATERMARK");
    sim.resolve(gateB.id, "DID_NOT_MEET");
    const hub = buildModalHubViewModel(sim.state, CONFIG, now(), routePlan);
    const byId = new Map(hub.rows.map((row) => [row.entityId, row]));
    assert.equal(hub.title, "City Hospital");
    assert.equal(byId.get(gateA.id)?.facility, "City Hospital");
    assert.deepEqual(byId.get(gateA.id)?.badge, { label: "Visit Submitted", tone: "success" });
    assert.deepEqual(byId.get(gateB.id)?.badge, { label: "Did Not Meet", tone: "info" });
    assert.equal(byId.get(gateA.id)?.actionsEnabled, false);
    assert.equal(hub.hasUnresolvedEntities, true, "the chemist is still open");

    assert.equal(RESOLVED_BADGES.ON_SITE.label, "Visit Submitted");
    assert.equal(RESOLVED_BADGES.LEFT_WITHOUT_SUBMIT.label, "Auto-diverted (left location)");
    assert.equal(RESOLVED_BADGES.MR_DIVERTED.label, "Diverted");
  });

  it("is empty once no stop is active, and announces the advance to the next stop", () => {
    const { doctors, routePlan } = threeStops();
    const { sim, now, advance } = simulate(routePlan);
    const firstStopId = sim.state.activeStopId!;
    sim.ping(north(10));
    advance(DWELL);
    sim.tick();
    assert.equal(buildStopAdvanceMessage(sim.state, firstStopId), null, "still on the opened stop");
    sim.resolve(doctors[0]!.id, "ON_SITE");
    assert.equal(buildStopAdvanceMessage(sim.state, firstStopId), "Stop 1 Complete — Arming Stop 2");

    const secondStopId = sim.state.activeStopId!;
    sim.divert("Road / Access Issue");
    assert.equal(buildStopAdvanceMessage(sim.state, secondStopId), "Stop 2 Diverted — Arming Stop 3");
    const thirdStopId = sim.state.activeStopId!;
    sim.divert("Clinic Closed");
    assert.equal(buildStopAdvanceMessage(sim.state, thirdStopId), "Stop 3 Diverted — Revisit a diverted stop or End Route");
    assert.deepEqual(buildModalHubViewModel(sim.state, CONFIG, now()).rows, []);
  });
});

describe("End Route summary", () => {
  it("counts submitted, Did Not Meet, formal divert, left-location and the end-of-day remainder", () => {
    const gateA = doctorAt(BASE, "MAIN_GATE", "Dr. A");
    const gateB = doctorAt(BASE, "MAIN_GATE", "Dr. B");
    const diverted = doctorAt(north(5000), "FRONT_DOOR", "Dr. C");
    const walkedAway = doctorAt(north(10_000), "FRONT_DOOR", "Dr. D");
    const lastDoctor = doctorAt(north(15_000), "FRONT_DOOR", "Dr. E");
    const lastChemist = chemistAt(north(15_030), "Last Pharmacy");
    const routePlan = plan([stop(1, [gateA, gateB]), stop(2, [diverted]), stop(3, [walkedAway]), stop(4, [lastDoctor, lastChemist])]);
    const { sim, advance } = simulate(routePlan);

    sim.ping(north(5));
    advance(DWELL);
    sim.tick();
    sim.resolve(gateA.id, "ON_SITE");
    sim.resolve(gateB.id, "DID_NOT_MEET");
    sim.divert("Doctor Unavailable");
    const arrived = sim.ping(north(10_010));
    sim.ping(north(10_300));
    advance(LEAVE_SEC);
    const left = sim.tick();

    assert.deepEqual(buildEndRouteSummary(sim.state), {
      planned: 6,
      submitted: 1,
      didNotMeet: 1,
      diverted: 1,
      leftWithoutSubmit: 1,
      endOfDay: 0,
      remainingToAutoClose: 2,
    });

    assert.deepEqual(deriveTrackerFeedback(arrived, sim.state), [{ kind: "ARRIVED", message: "Arrived at Stop 3." }]);
    assert.deepEqual(deriveTrackerFeedback(left, sim.state), [
      { kind: "LEFT_WITHOUT_SUBMIT", message: "Visit auto-diverted due to leaving location.", entityNames: ["Dr. D"] },
    ]);

    assert.deepEqual(deriveTrackerFeedback(sim.end(), sim.state), [], "End Route never raises a Red Alert");
    assert.deepEqual(buildEndRouteSummary(sim.state), {
      planned: 6,
      submitted: 1,
      didNotMeet: 1,
      diverted: 1,
      leftWithoutSubmit: 1,
      endOfDay: 2,
      remainingToAutoClose: 0,
    });
    assert.equal(TRACKER_COPY.eodReassurance, "Unfinished stops will close as end-of-day with no Red Alert.");
  });
});

describe("Sniper Ping copy", () => {
  function unlocked() {
    const doctor = doctorAt(BASE);
    const { sim, advance } = simulate(plan([stop(1, [doctor]), stop(2, [doctorAt(north(5000))])]));
    sim.ping(north(10));
    advance(DWELL);
    sim.tick();
    return { sim, pinId: sim.pinIdOf(doctor.id) };
  }

  it("maps a sharp doorstep fix and a watermark submit to the exact success titles", () => {
    const { sim, pinId } = unlocked();
    const onSite = sim.sniper(pinId, north(12));
    assert.equal(onSite.mode, "ON_SITE");
    assert.deepEqual(sniperOutcomeCopy(onSite, "VISIT"), { kind: "SUCCESS", title: "Visit Submitted" });
    assert.deepEqual(sniperOutcomeCopy(onSite, "DID_NOT_MEET"), { kind: "SUCCESS", title: "Did Not Meet Submitted" });

    const watermark = sim.sniper(pinId, null);
    assert.equal(watermark.mode, "SUBMITTED_VIA_WATERMARK");
    assert.deepEqual(sniperOutcomeCopy(watermark, "VISIT"), { kind: "SUCCESS", title: "Visit Submitted (Watermark)" });
    assert.deepEqual(sniperOutcomeCopy(watermark, "DID_NOT_MEET"), { kind: "SUCCESS", title: "Did Not Meet Submitted (Watermark)" });
  });

  it("keeps the Master Guide hard-block messages verbatim; only a closed visit cannot be retried", () => {
    const { sim, pinId } = unlocked();
    const tooFar = sniperOutcomeCopy(sim.sniper(pinId, north(80)), "VISIT");
    assert.deepEqual(tooFar, {
      kind: "BLOCKED",
      code: "TOO_FAR",
      title: "Too far from the doorstep",
      message: "You must be at the clinic/chemist to submit. Please return to the doorstep.",
      canRetry: true,
    });
    const mocked = sniperOutcomeCopy(sim.sniper(pinId, north(10), { mocked: true }), "VISIT");
    assert.equal(mocked.kind === "BLOCKED" && mocked.message, SNIPER_MESSAGES.MOCK_LOCATION);
    assert.equal(mocked.kind === "BLOCKED" && mocked.canRetry, true);

    const closed = sniperOutcomeCopy(sim.sniper("FRONT_DOOR:unknown", north(10)), "VISIT");
    assert.equal(closed.kind === "BLOCKED" && closed.canRetry, false);
    assert.equal(SNIPER_MESSAGES.WATERMARK_EXPIRED, "Watermark expired because you left the area. Please return to the clinic doorstep to submit.");
  });
});

describe("Did Not Meet / divert reasons", () => {
  it("requires a chip, requires a note for Other, and appends an optional note", () => {
    assert.deepEqual(composeReason(null, "note"), { ok: false, error: "Pick a reason." });
    assert.deepEqual(composeReason("Other", "   "), { ok: false, error: "Add a short note for Other." });
    assert.deepEqual(composeReason("Other", "  Doctor at a conference "), { ok: true, reason: "Doctor at a conference" });
    assert.deepEqual(composeReason("On Leave", ""), { ok: true, reason: "On Leave" });
    assert.deepEqual(composeReason("Clinic Closed", " back Monday "), { ok: true, reason: "Clinic Closed: back Monday" });
  });
});

describe("Home entry: Resume Active Route", () => {
  const routePlan = plan([stop(1, [doctorAt(BASE)])]);
  const home = resolveMrHomeState({ isBenched: false, payload: payload([routePlan]), todayIst: TODAY });

  it("reads OPEN / ENDED only for today's plan on this phone", () => {
    const { sim } = simulate(routePlan);
    assert.equal(routeTrackingStatus(sim.state, routePlan.id), "OPEN");
    assert.equal(routeTrackingStatus(sim.state, "another-plan"), null);
    assert.equal(routeTrackingStatus(null, routePlan.id), null);
    sim.end();
    assert.equal(routeTrackingStatus(sim.state, routePlan.id), "ENDED");
  });

  it("an open local route switches the hero to Resume Active Route before the server knows it started", () => {
    assert.equal(home.kind === "ROUTE" && home.status, "PLANNED");
    const start = resolveHeroModel({ home, hydrating: false });
    assert.equal(start.kind === "ACTIVE" && start.title, "Start Today's Route");
    const resume = resolveHeroModel({ home, hydrating: false, trackingStatus: "OPEN" });
    assert.ok(resume.kind === "ACTIVE");
    assert.equal(resume.title, "Resume Active Route");
    assert.equal(resume.status, "IN_PROGRESS");
    const ended = resolveHeroModel({ home, hydrating: false, trackingStatus: "ENDED" });
    assert.equal(ended.kind === "ACTIVE" && ended.title, "View Today's Summary");
  });
});

describe("Start Navigation pre-flight", () => {
  it("never waits past the config budget, treats a notification denial as a tip, then starts", async () => {
    const calls: string[] = [];
    const outcome = await runStartNavigation({
      syncConfig: () => new Promise(() => calls.push("sync")),
      requestNotifications: async () => {
        calls.push("notifications");
        return "DENIED";
      },
      startRoute: async () => {
        calls.push("start");
        return { ok: true, resumed: false };
      },
      configBudgetMs: 5,
    });
    assert.deepEqual(calls, ["sync", "notifications", "start"]);
    assert.deepEqual(outcome, { kind: "STARTED", resumed: false, notificationsHidden: true });
  });

  it("keeps going when the sync or the permission request fails, and surfaces the location gate", async () => {
    const outcome = await runStartNavigation({
      syncConfig: () => Promise.reject(new Error("offline")),
      requestNotifications: () => Promise.reject(new Error("no activity")),
      startRoute: async () => ({ ok: false, code: "LOCATION_REQUIRED", message: LOCATION_REQUIRED_MESSAGE }),
    });
    assert.deepEqual(outcome, { kind: "LOCATION_REQUIRED", message: LOCATION_REQUIRED_MESSAGE });
  });
});

describe("Visit check-in commit", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
  });

  async function unlockedOnRuntime() {
    const doctor = doctorAt(BASE);
    const routePlan = plan([stop(1, [doctor]), stop(2, [doctorAt(north(5000))])]);
    const h = await createRuntimeHarness({ online: false });
    cleanups.push(async () => h.runtime.shutdown());
    await h.runtime.startRoute(routePlan);
    await h.runtime.handleLocationPing(h.clock.fix(north(10)));
    h.clock.advance(DWELL);
    await h.runtime.handleClockTick();
    return { h, doctor, pinId: `FRONT_DOOR:${doctor.doctor_id}` };
  }

  const visitSubmissions = async (h: Awaited<ReturnType<typeof createRuntimeHarness>>) =>
    (await peekOutboxBatch(h.db)).map(toSyncItem).filter((item) => item.event_type === "VISIT_SUBMISSION");

  it("commits ON_SITE with the Sniper fix, arrival and time on site in the same step that finishes the visit", async () => {
    const { h, doctor, pinId } = await unlockedOnRuntime();
    h.location.immediateFix = h.clock.fix(north(12), { accuracyM: 6 });
    const run = await runSniperPingForEntity(h.runtime, pinId, doctor.id);
    assert.ok(run.evaluation.allowed);
    await commitVisitResolution(h.runtime, h.clock.clock, { entityId: doctor.id, outcome: run.evaluation.mode, run: { evaluation: run.evaluation, fix: run.fix } });

    const [item] = await visitSubmissions(h);
    assert.ok(item?.event_type === "VISIT_SUBMISSION");
    assert.equal(item.payload.route_stop_target_id, doctor.id);
    assert.equal(item.payload.status, "ON_SITE");
    assert.equal(item.payload.met, true);
    assert.equal(item.payload.arrived_at, new Date(T0).toISOString());
    assert.equal(item.payload.time_on_site_seconds, DWELL);
    assert.equal(item.payload.sniper_fix?.accuracy_meters, 6);
    const state = h.runtime.getSnapshot().state;
    assert.equal(state?.stops[0]?.entities[0]?.outcome, "ON_SITE");
    assert.equal(state?.stops[0]?.status, "COMPLETED");
  });

  it("commits DID_NOT_MEET with its reason, and refuses once the route has ended", async () => {
    const { h, doctor, pinId } = await unlockedOnRuntime();
    h.location.immediateFix = h.clock.fix(north(12), { accuracyM: 6 });
    const run = await runSniperPingForEntity(h.runtime, pinId, doctor.id);
    assert.ok(run.evaluation.allowed);
    const passed = { evaluation: run.evaluation, fix: run.fix };
    await commitVisitResolution(h.runtime, h.clock.clock, { entityId: doctor.id, outcome: "DID_NOT_MEET", run: passed, didNotMeetReason: "On Leave" });

    const [item] = await visitSubmissions(h);
    assert.ok(item?.event_type === "VISIT_SUBMISSION");
    assert.equal(item.payload.status, "DID_NOT_MEET");
    assert.equal(item.payload.met, false);
    assert.equal(item.payload.did_not_meet_reason, "On Leave");

    await h.runtime.endRoute(DAY_NOTE);
    await assert.rejects(
      commitVisitResolution(h.runtime, h.clock.clock, { entityId: doctor.id, outcome: "ON_SITE", run: passed }),
      (err: unknown) => err instanceof TrackerInputError && err.code === "ROUTE_ENDED",
    );
    assert.equal((await visitSubmissions(h)).length, 1);
  });
});
