import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_TRACKER_CONFIG, trackerConfigFromSettings } from "../src/features/tracker/config";
import { TRACKER_INPUT_MESSAGES, TrackerInputError, abandonRoute, endRoute, processLocationPing, startRoute } from "../src/features/tracker/engine";
import { trackerEventToOutboxItem } from "../src/features/tracker/outbox-mappers";
import { SNIPER_MESSAGES } from "../src/features/tracker/sniper";
import { allStopsPermanentlyFinished, hasPendingStops, hasRevisitableDivertedStops } from "../src/features/tracker/state-queries";
import { TrackerStateSchema, type TrackerState } from "../src/features/tracker/types";
import { plan, stop } from "./support/home-fixtures";
import {
  AREA_ID,
  BASE,
  DAY_NOTE,
  OTHER_AREA_ID,
  T0,
  MONO0,
  adHocInput,
  adHocSubject,
  chemistAt,
  createTrackerSim,
  doctorAt,
  north,
  ofType,
  typesOf,
} from "./support/tracker-fixtures";

const DWELL = DEFAULT_TRACKER_CONFIG.doorstepDwellSec;
const YELLOW_SEC = DEFAULT_TRACKER_CONFIG.yellowZoneMinutes * 60;
const LEAVE_SEC = DEFAULT_TRACKER_CONFIG.leaveDurationSec;

/** One FRONT_DOOR doctor at BASE, plus a far-away second stop so arming can be observed. */
function singleDoctorRoute() {
  const doctor = doctorAt(BASE);
  const later = doctorAt(north(5000), "FRONT_DOOR", "Dr. Later");
  const routePlan = plan([stop(1, [doctor]), stop(2, [later])]);
  return { routePlan, doctor, later };
}

/** Arrives at the doctor's doorstep and waits out the dwell, so the form is unlocked. */
function unlockedDoctor() {
  const route = singleDoctorRoute();
  const sim = createTrackerSim(route.routePlan);
  sim.ping(north(10));
  sim.advance(DWELL);
  sim.tick();
  const pinId = sim.pinIdOf(route.doctor.id);
  assert.equal(sim.state.pins[pinId]?.dwellUnlocked, true);
  return { ...route, sim, pinId };
}

describe("configuration", () => {
  it("overlays cached system_settings on the defaults and ignores malformed values", () => {
    const config = trackerConfigFromSettings({
      arrival_radius_android_m: 150,
      doorstep_dwell_sec: 90,
      leave_radius_m: "300",
      gps_accuracy_max_m: -5,
      unrelated_key: 1,
    });
    assert.equal(config.arrivalRadiusAndroidM, 150);
    assert.equal(config.doorstepDwellSec, 90);
    assert.equal(config.leaveRadiusM, DEFAULT_TRACKER_CONFIG.leaveRadiusM);
    assert.equal(config.accuracyBarM, DEFAULT_TRACKER_CONFIG.accuracyBarM);
  });

  it("drives every threshold from the config (a longer dwell keeps the form locked)", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan, { config: { ...DEFAULT_TRACKER_CONFIG, doorstepDwellSec: 120 } });
    sim.ping(north(10));
    sim.advance(DWELL);
    sim.tick();
    assert.equal(sim.state.pins[sim.pinIdOf(doctor.id)]?.dwellUnlocked, false);
    sim.advance(60);
    assert.deepEqual(typesOf(sim.tick()), ["DWELL_UNLOCKED"]);
  });
});

describe("startRoute", () => {
  it("arms only the first unresolved stop and carries server-closed targets over", () => {
    const done = doctorAt(north(100));
    done.status = "ON_SITE";
    const open = doctorAt(north(900));
    const routePlan = plan([stop(2, [open]), stop(1, [done])]);
    const { nextState, events } = startRoute(routePlan, T0, MONO0, "ANDROID");
    assert.equal(nextState.stops[0]?.status, "COMPLETED");
    assert.equal(nextState.activeStopId, routePlan.stops[0]?.id);
    assert.deepEqual(typesOf(events), ["STOP_ARMED"]);
    assert.deepEqual(Object.keys(nextState.pins), [`FRONT_DOOR:${open.doctor_id}`]);
  });
});

describe("mock GPS guard", () => {
  it("never lets a mocked fix arrive, start a dwell, save or expire a watermark — only sets mockedSeen", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    const pinId = sim.pinIdOf(doctor.id);
    assert.deepEqual(sim.ping(BASE, { mocked: true }), []);
    assert.equal(sim.state.pins[pinId]?.mockedSeen, true);
    sim.advance(DWELL * 3);
    sim.ping(BASE, { mocked: true, accuracyM: 3 });
    sim.tick();
    assert.equal(sim.state.stops[0]?.status, "PLANNED");
    assert.equal(sim.state.lastFix, null);
    assert.equal(sim.state.pins[pinId]?.dwellStartedAt, null);
    assert.equal(sim.state.pins[pinId]?.watermark, null);
  });

  it("never lets a mocked fix expire a watermark or start a red clock; sniper allows mocked silently", () => {
    const { sim, pinId } = unlockedDoctor();
    const watermark = sim.state.pins[pinId]?.watermark;
    assert.ok(watermark);
    sim.ping(north(400), { mocked: true, accuracyM: 3 });
    assert.deepEqual(sim.state.pins[pinId]?.watermark, watermark);
    assert.equal(sim.state.pins[pinId]?.redStartedAt, null);
    assert.equal(sim.state.pins[pinId]?.mockedSeen, true);
    const verdict = sim.sniper(pinId, north(5), { mocked: true, accuracyM: 3 });
    assert.equal(verdict.allowed, true);
    assert.equal(verdict.allowed ? verdict.mode : null, "ON_SITE");
  });
});

describe("monotonic clock guard", () => {
  it("a +5 min phone clock jump with 5 s of real time does not unlock the 60 s doorstep lock", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(10));
    const pinId = sim.pinIdOf(doctor.id);
    sim.advance(5);
    const events = sim.ping(north(12), { wallSkewMs: 5 * 60_000 });
    assert.equal(ofType(events, "DWELL_UNLOCKED").length, 0);
    assert.equal(sim.state.pins[pinId]?.dwellUnlocked, false);

    sim.advance(DWELL - 5 - 1);
    sim.tick();
    assert.equal(sim.state.pins[pinId]?.dwellUnlocked, false, "59 s of monotonic time is not enough");
    sim.advance(1);
    assert.deepEqual(typesOf(sim.tick()), ["DWELL_UNLOCKED"]);
  });

  it("falls back to the GPS fix time when the monotonic source restarts (reboot / app restart)", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(10));
    sim.setClocks({ monotonicMs: 1_000, wallMs: T0 + 30_000 });
    sim.tick();
    assert.equal(sim.state.clock.elapsedMs, 30_000);
    assert.equal(sim.state.pins[sim.pinIdOf(doctor.id)]?.dwellUnlocked, false);
    sim.advance(DWELL - 30);
    assert.deepEqual(typesOf(sim.tick()), ["DWELL_UNLOCKED"]);
  });

  it("never moves the timeline backwards when the wall clock is also set back", () => {
    const { routePlan } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.advance(20);
    sim.tick();
    sim.setClocks({ monotonicMs: 10, wallMs: T0 - 3_600_000 });
    sim.tick();
    assert.equal(sim.state.clock.elapsedMs, 20_000);
  });
});

describe("single-stop arming", () => {
  it("ignores a Stop 2 clinic 40 m away until every entity on Stop 1 is finished", () => {
    const doctor1 = doctorAt(BASE);
    const chemist1 = chemistAt(north(-100));
    const clinic2 = doctorAt(north(40), "FRONT_DOOR", "Dr. Next Door");
    const routePlan = plan([stop(1, [doctor1, chemist1]), stop(2, [clinic2])]);
    const [stop1, stop2] = routePlan.stops;
    const sim = createTrackerSim(routePlan);

    const atClinic2 = sim.ping(north(40));
    assert.deepEqual(ofType(atClinic2, "ARRIVED").map((e) => e.stopId), [stop1?.id], "only Stop 1 can arrive");
    assert.deepEqual(Object.keys(sim.state.pins).sort(), [sim.pinIdOf(doctor1.id), sim.pinIdOf(chemist1.id)].sort());
    assert.equal(sim.state.stops[1]?.status, "PLANNED");

    sim.advance(DWELL);
    sim.tick();
    sim.resolve(doctor1.id, "ON_SITE");
    sim.ping(north(40));
    assert.equal(sim.state.activeStopId, stop1?.id, "chemist still open: Stop 2 stays disarmed");
    assert.equal(sim.state.stops[1]?.status, "PLANNED");

    sim.ping(north(-95));
    sim.advance(DWELL);
    sim.tick();
    const armed = sim.resolve(chemist1.id, "DID_NOT_MEET");
    assert.deepEqual(typesOf(armed), ["ENTITY_RESOLVED", "STOP_ARMED"]);
    assert.equal(sim.state.stops[0]?.status, "COMPLETED");
    assert.equal(sim.state.activeStopId, stop2?.id);

    const arrived = sim.ping(north(40));
    assert.deepEqual(ofType(arrived, "ARRIVED").map((e) => e.stopId), [stop2?.id]);
  });
});

describe("arrival and multi-pin stops", () => {
  function hospitalStop() {
    const drA = doctorAt(BASE, "MAIN_GATE", "Dr. A");
    const drB = doctorAt(BASE, "MAIN_GATE", "Dr. B");
    const chemist = chemistAt(north(150));
    const routePlan = plan([stop(1, [drA, drB, chemist])]);
    return { drA, drB, chemist, routePlan };
  }

  it("marks the whole stop ARRIVED once when either pin's circle is crossed", () => {
    const { chemist, routePlan } = hospitalStop();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(400));
    assert.equal(sim.state.stops[0]?.status, "PLANNED");
    const arrived = ofType(sim.ping(north(250)), "ARRIVED");
    assert.equal(arrived.length, 1);
    assert.equal(arrived[0]?.pinId, sim.pinIdOf(chemist.id), "crossed the chemist's 120 m circle first");
    assert.equal(sim.state.stops[0]?.arrivedAt?.wallMs, T0);
    sim.ping(north(100));
    sim.ping(BASE);
    assert.equal(ofType(sim.events, "ARRIVED").length, 1);
  });

  it("uses the 200 m circle on iPhone and 120 m on Android", () => {
    const { routePlan } = singleDoctorRoute();
    const android = createTrackerSim(routePlan, { platform: "ANDROID" });
    const ios = createTrackerSim(routePlan, { platform: "IOS" });
    assert.equal(ofType(android.ping(north(180)), "ARRIVED").length, 0);
    assert.equal(ofType(ios.ping(north(180)), "ARRIVED").length, 1);
    assert.equal(ofType(android.ping(north(115)), "ARRIVED").length, 1);
  });

  it("one Main Gate dwell unlocks both doctors on the gate; the chemist needs its own dwell", () => {
    const { drA, drB, chemist, routePlan } = hospitalStop();
    const sim = createTrackerSim(routePlan);
    const gatePin = sim.pinIdOf(drA.id);
    const chemistPin = sim.pinIdOf(chemist.id);
    assert.equal(sim.pinIdOf(drB.id), gatePin, "doctors on one gate share a pinId");
    assert.notEqual(chemistPin, gatePin);
    assert.equal(sim.state.stops[0]?.pins.length, 2);

    sim.ping(north(10));
    sim.advance(DWELL);
    const unlocked = ofType(sim.tick(), "DWELL_UNLOCKED");
    assert.equal(unlocked.length, 1);
    assert.equal(unlocked[0]?.pinId, gatePin);
    assert.deepEqual([...(unlocked[0]?.entityIds ?? [])].sort(), [drA.id, drB.id].sort());
    assert.equal(sim.state.pins[chemistPin]?.dwellUnlocked, false);
    assert.equal(sim.sniper(chemistPin, north(150)).allowed, false);
    assert.throws(() => sim.resolve(chemist.id, "ON_SITE"), (err: unknown) => err instanceof TrackerInputError && err.code === "DWELL_LOCKED");

    sim.resolve(drA.id, "ON_SITE");
    sim.resolve(drB.id, "DID_NOT_MEET");
    sim.ping(north(140));
    sim.advance(DWELL - 1);
    sim.tick();
    assert.equal(sim.state.pins[chemistPin]?.dwellUnlocked, false);
    sim.advance(1);
    assert.deepEqual(ofType(sim.tick(), "DWELL_UNLOCKED").map((e) => e.pinId), [chemistPin]);
  });
});

describe("coarse cell-tower guard", () => {
  it("a 350m-accuracy blob on the pin neither arrives nor starts the dwell; a 40m urban GPS fix does both", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    const pinId = sim.pinIdOf(doctor.id);

    assert.deepEqual(typesOf(sim.ping(north(10), { accuracyM: 350 })), ["LOCATION_PING"]);
    assert.equal(sim.state.stops[0]?.status, "PLANNED");
    sim.advance(DWELL);
    assert.deepEqual(sim.tick(), [], "no dwell was ever started");

    assert.deepEqual(typesOf(sim.ping(north(10), { accuracyM: 40 })), ["LOCATION_PING", "ARRIVED", "DWELL_STARTED"]);
    assert.equal(sim.state.pins[pinId]?.watermark, null, "40m is never sharp enough for a watermark");
    sim.advance(DWELL);
    assert.deepEqual(typesOf(sim.tick()), ["DWELL_UNLOCKED"]);
  });

  it("after arrival, a blob landing inside 50m still cannot start the doorstep dwell", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(90), { accuracyM: 15 });
    assert.equal(sim.state.stops[0]?.status, "ARRIVED");

    assert.deepEqual(typesOf(sim.ping(north(5), { accuracyM: 350 })), [], "a coarse re-read of the same spot is not a new breadcrumb");
    assert.equal(sim.state.pins[sim.pinIdOf(doctor.id)]?.dwellStartedAt, null);
    assert.deepEqual(typesOf(sim.ping(north(5), { accuracyM: 100 })), ["DWELL_STARTED"], "exactly 100m still counts");
  });
});

describe("non-resetting doorstep lock", () => {
  it("keeps the clock running after drifting to 75 m and through dead GPS", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(40));
    const pinId = sim.pinIdOf(doctor.id);
    const startedAt = sim.state.pins[pinId]?.dwellStartedAt;
    assert.ok(startedAt);

    sim.advance(10);
    sim.ping(north(75), { accuracyM: 35 });
    sim.advance(10);
    sim.ping(north(30));
    assert.deepEqual(sim.state.pins[pinId]?.dwellStartedAt, startedAt, "re-entering does not restart the clock");

    sim.advance(DWELL - 20);
    assert.deepEqual(typesOf(sim.tick()), ["DWELL_UNLOCKED"]);
    assert.equal(ofType(sim.events, "DWELL_STARTED").length, 1);
  });
});

describe("watermark", () => {
  function frontDoorAndChemist() {
    const doctor = doctorAt(BASE);
    const chemist = chemistAt(north(5));
    const sim = createTrackerSim(plan([stop(1, [doctor, chemist])]));
    const watermarkOf = (pinId: string) => sim.state.pins[pinId]?.watermark ?? null;
    return { sim, watermarkOf, doctorPin: sim.pinIdOf(doctor.id), chemistPin: sim.pinIdOf(chemist.id) };
  }

  it("keeps the best <= 20 m fix inside 50 m; weaker fixes never replace it", () => {
    const { sim, watermarkOf, doctorPin } = frontDoorAndChemist();
    sim.ping(north(2), { accuracyM: 35 });
    assert.equal(watermarkOf(doctorPin), null, "a weak fix never creates a watermark");
    sim.ping(north(2), { accuracyM: 12 });
    assert.equal(watermarkOf(doctorPin)?.accuracyM, 12);
    sim.ping(north(3), { accuracyM: 18 });
    assert.equal(watermarkOf(doctorPin)?.accuracyM, 12);
    sim.ping(north(4), { accuracyM: 6 });
    assert.equal(watermarkOf(doctorPin)?.accuracyM, 6);
    sim.ping(north(80), { accuracyM: 5 });
    assert.equal(watermarkOf(doctorPin)?.accuracyM, 6, "a sharp fix outside 50 m is not saved");
  });

  it("a weak bounce cannot expire it; a sharp fix past 100 m expires FRONT_DOOR and CHEMIST", () => {
    const { sim, watermarkOf, doctorPin, chemistPin } = frontDoorAndChemist();
    sim.ping(north(2), { accuracyM: 10 });
    sim.ping(north(150), { accuracyM: 45 });
    assert.ok(watermarkOf(doctorPin));
    assert.ok(watermarkOf(chemistPin));

    sim.ping(north(-90), { accuracyM: 10 });
    assert.ok(watermarkOf(doctorPin), "90 m is still inside the 100 m expiry");
    assert.ok(watermarkOf(chemistPin), "95 m is still inside the 100 m expiry");
    const expired = sim.ping(north(-105), { accuracyM: 10 });
    assert.deepEqual(ofType(expired, "WATERMARK_EXPIRED").map((e) => e.pinId).sort(), [doctorPin, chemistPin].sort());
    assert.equal(watermarkOf(doctorPin), null);
    assert.equal(watermarkOf(chemistPin), null);

    sim.ping(north(1), { accuracyM: 9 });
    assert.equal(watermarkOf(doctorPin)?.accuracyM, 9, "returning to the door saves a new one");
  });

  it("a MAIN_GATE watermark survives the whole 250 m campus", () => {
    const doctor = doctorAt(BASE, "MAIN_GATE");
    const sim = createTrackerSim(plan([stop(1, [doctor])]));
    const pinId = sim.pinIdOf(doctor.id);
    sim.ping(north(5), { accuracyM: 10 });
    sim.ping(north(105), { accuracyM: 10 });
    sim.ping(north(245), { accuracyM: 10 });
    sim.ping(north(400), { accuracyM: 60 });
    assert.ok(sim.state.pins[pinId]?.watermark);
    sim.ping(north(255), { accuracyM: 10 });
    assert.equal(sim.state.pins[pinId]?.watermark, null);
  });
});

describe("Sniper Ping", () => {
  it("sharp and within 50 m submits ON_SITE", () => {
    const { sim, pinId } = unlockedDoctor();
    const verdict = sim.sniper(pinId, north(30), { accuracyM: 10 });
    assert.equal(verdict.allowed, true);
    assert.equal(verdict.mode, "ON_SITE");
  });

  it("sharp but beyond 50 m hard-blocks even with a valid watermark", () => {
    const { sim, pinId } = unlockedDoctor();
    assert.ok(sim.state.pins[pinId]?.watermark);
    const verdict = sim.sniper(pinId, north(70), { accuracyM: 10 });
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.allowed ? null : verdict.reason, SNIPER_MESSAGES.TOO_FAR);
    assert.equal(verdict.allowed ? null : verdict.reason, "You must be at the clinic/chemist to submit. Please return to the doorstep.");
  });

  it("a weak fix or a timeout falls back to a valid watermark", () => {
    const { sim, pinId } = unlockedDoctor();
    for (const verdict of [sim.sniper(pinId, north(70), { accuracyM: 35 }), sim.sniper(pinId, null)]) {
      assert.equal(verdict.allowed, true);
      assert.equal(verdict.mode, "SUBMITTED_VIA_WATERMARK");
      assert.deepEqual(verdict.allowed && verdict.watermark, sim.state.pins[pinId]?.watermark);
    }
  });

  it("a weak fix or a timeout with no watermark hard-blocks", () => {
    const { sim, pinId } = unlockedDoctor();
    sim.ping(north(120), { accuracyM: 10 });
    assert.equal(sim.state.pins[pinId]?.watermark, null);
    const expected = "Watermark expired because you left the area. Please return to the clinic doorstep to submit.";
    for (const verdict of [sim.sniper(pinId, north(40), { accuracyM: 35 }), sim.sniper(pinId, null)]) {
      assert.equal(verdict.allowed, false);
      assert.equal(verdict.allowed ? null : verdict.reason, expected);
    }
    assert.equal(sim.sniper(pinId, north(20), { accuracyM: 10 }).mode, "ON_SITE", "an accurate on-site ping still submits");
  });

  it("refuses while the doorstep dwell is still running", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(5));
    const verdict = sim.sniper(sim.pinIdOf(doctor.id), north(5));
    assert.equal(verdict.allowed ? null : verdict.code, "DWELL_LOCKED");
  });
});

describe("yellow alert", () => {
  it("fires once after 30 min in the gray zone and resets when the MR returns within 50 m", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(100));
    const pinId = sim.pinIdOf(doctor.id);
    assert.equal(sim.state.pins[pinId]?.yellowStartedAt?.elapsedMs, 0, "the clock starts at ARRIVED");

    sim.advance(YELLOW_SEC - 60);
    sim.ping(north(110));
    sim.ping(north(30));
    assert.equal(sim.state.pins[pinId]?.yellowStartedAt, null, "doorstep resets the clock");

    sim.advance(60);
    sim.ping(north(120));
    sim.advance(YELLOW_SEC - 1);
    assert.equal(ofType(sim.tick(), "YELLOW_ALERT").length, 0);
    sim.advance(1);
    const fired = ofType(sim.tick(), "YELLOW_ALERT");
    assert.equal(fired.length, 1);
    assert.equal(fired[0]?.entityId, doctor.id);
    assert.equal(Math.round(fired[0]?.distanceM ?? -1), 120);
    assert.equal(sim.outcomeOf(doctor.id), null, "the visit stays open");

    sim.advance(YELLOW_SEC * 2);
    sim.ping(north(115));
    sim.tick();
    assert.equal(ofType(sim.events, "YELLOW_ALERT").length, 1);
  });

  it("is cancelled by crossing 250 m, which starts the red clock instead", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(100));
    const pinId = sim.pinIdOf(doctor.id);
    sim.advance(20 * 60);
    sim.ping(north(300));
    assert.equal(sim.state.pins[pinId]?.yellowStartedAt, null);
    assert.ok(sim.state.pins[pinId]?.redStartedAt);

    sim.advance(10);
    sim.ping(north(150));
    assert.equal(sim.state.pins[pinId]?.redStartedAt, null, "back inside 250 m: red stops");
    sim.advance(YELLOW_SEC - 1);
    sim.tick();
    assert.equal(ofType(sim.events, "YELLOW_ALERT").length, 0, "the yellow clock restarted from the return");
    assert.equal(ofType(sim.events, "LEFT_WITHOUT_SUBMIT").length, 0);
  });

  it("does not run for a linked pin while the MR is working another doorstep of the stop", () => {
    const doctor = doctorAt(BASE);
    const chemist = chemistAt(north(120));
    const sim = createTrackerSim(plan([stop(1, [doctor, chemist])]));
    sim.ping(north(5));
    sim.advance(YELLOW_SEC + 60);
    sim.ping(north(8));
    sim.tick();
    assert.equal(ofType(sim.events, "YELLOW_ALERT").length, 0);
  });
});

describe("red alert (LEFT_WITHOUT_SUBMIT)", () => {
  function linkedStopWithNext() {
    const doctor = doctorAt(BASE);
    const chemist = chemistAt(north(120));
    const next = doctorAt(north(5000), "FRONT_DOOR", "Dr. Next");
    const routePlan = plan([stop(1, [doctor, chemist]), stop(2, [next])]);
    return { doctor, chemist, next, routePlan };
  }

  it("submitting the doctor and driving away diverts only the chemist, then arms the next stop", () => {
    const { doctor, chemist, routePlan } = linkedStopWithNext();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(10));
    sim.advance(DWELL);
    sim.tick();
    sim.resolve(doctor.id, "ON_SITE");

    sim.ping(north(-400));
    assert.ok(sim.state.pins[sim.pinIdOf(chemist.id)]?.redStartedAt);
    sim.advance(LEAVE_SEC - 1);
    assert.equal(ofType(sim.ping(north(-800)), "LEFT_WITHOUT_SUBMIT").length, 0);
    sim.advance(1);
    const fired = sim.ping(north(-1200));

    const left = ofType(fired, "LEFT_WITHOUT_SUBMIT");
    assert.deepEqual(left.map((e) => e.entityId), [chemist.id]);
    assert.equal(left[0]?.arrivedAtMs, T0);
    assert.deepEqual(ofType(fired, "RED_ALERT").map((e) => e.entityIds), [[chemist.id]]);
    assert.equal(ofType(fired, "STOP_ARMED")[0]?.stopId, routePlan.stops[1]?.id);
    assert.equal(sim.outcomeOf(doctor.id), "ON_SITE");
    assert.equal(sim.outcomeOf(chemist.id), "LEFT_WITHOUT_SUBMIT");
    assert.equal(sim.state.stops[0]?.status, "COMPLETED");
  });

  it("resets when the MR walks back within 50 m before 60 s", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(20));
    sim.ping(north(300));
    sim.advance(LEAVE_SEC - 10);
    sim.ping(north(20));
    assert.equal(sim.state.pins[sim.pinIdOf(doctor.id)]?.redStartedAt, null);
    sim.ping(north(300));
    sim.advance(LEAVE_SEC - 1);
    sim.tick();
    assert.equal(ofType(sim.events, "LEFT_WITHOUT_SUBMIT").length, 0);
    sim.advance(1);
    assert.deepEqual(typesOf(sim.tick()), ["LEFT_WITHOUT_SUBMIT", "RED_ALERT", "STOP_ARMED"]);
  });

  it("ignores a weak fix beyond 250 m; only a sharp fix starts the red clock", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    const pinId = sim.pinIdOf(doctor.id);
    const redStartedAt = () => sim.state.pins[pinId]?.redStartedAt ?? null;
    sim.ping(north(20));

    sim.ping(north(320), { accuracyM: 120 });
    assert.equal(redStartedAt(), null, "a 120 m-accuracy bounce at 320 m is not a departure");
    sim.advance(LEAVE_SEC * 3);
    sim.ping(north(320), { accuracyM: 120 });
    sim.tick();
    assert.equal(ofType(sim.events, "LEFT_WITHOUT_SUBMIT").length, 0);
    assert.equal(sim.outcomeOf(doctor.id), null);

    sim.ping(north(320), { accuracyM: 15 });
    assert.ok(redStartedAt(), "a 15 m-accuracy fix at 320 m starts the clock");
    sim.advance(LEAVE_SEC);
    assert.deepEqual(typesOf(sim.tick()).filter((type) => type === "LEFT_WITHOUT_SUBMIT" || type === "RED_ALERT"), [
      "LEFT_WITHOUT_SUBMIT",
      "RED_ALERT",
    ]);
  });

  it("does not start for a pin the MR has not come near while still at the stop (iPhone 200 m arrival)", () => {
    const doctor = doctorAt(BASE);
    const chemist = chemistAt(north(190));
    const sim = createTrackerSim(plan([stop(1, [doctor, chemist])]), { platform: "IOS" });
    sim.ping(north(-190));
    assert.equal(sim.state.stops[0]?.status, "ARRIVED");
    sim.advance(LEAVE_SEC * 3);
    sim.tick();
    assert.equal(ofType(sim.events, "LEFT_WITHOUT_SUBMIT").length, 0);

    sim.ping(north(-600));
    sim.advance(LEAVE_SEC);
    sim.tick();
    assert.deepEqual(ofType(sim.events, "LEFT_WITHOUT_SUBMIT").map((e) => e.entityId).sort(), [doctor.id, chemist.id].sort());
  });

  it("is cancelled by resolving the entity", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(10));
    sim.advance(DWELL);
    sim.tick();
    sim.ping(north(260));
    sim.resolve(doctor.id, "SUBMITTED_VIA_WATERMARK");
    sim.advance(LEAVE_SEC * 2);
    sim.ping(north(900));
    assert.equal(ofType(sim.events, "LEFT_WITHOUT_SUBMIT").length, 0);
  });
});

describe("formal divert (MR_DIVERTED)", () => {
  it("requires a reason, keeps finished entities, diverts the rest and arms the next stop", () => {
    const doctor = doctorAt(BASE);
    const chemist = chemistAt(north(100));
    const next = doctorAt(north(5000));
    const routePlan = plan([stop(1, [doctor, chemist]), stop(2, [next])]);
    const sim = createTrackerSim(routePlan);
    sim.ping(north(10));
    sim.advance(DWELL);
    sim.tick();
    sim.resolve(doctor.id, "DID_NOT_MEET");
    sim.ping(north(300));

    assert.throws(() => sim.divert("   "), (err: unknown) => err instanceof TrackerInputError && err.code === "DIVERT_REASON_REQUIRED");
    const events = sim.divert("  Chemist shop shut  ");
    assert.deepEqual(typesOf(events), ["MR_DIVERTED", "STOP_ARMED"]);
    const diverted = ofType(events, "MR_DIVERTED")[0];
    assert.equal(diverted?.entityId, chemist.id);
    assert.equal(diverted?.reason, "Chemist shop shut");
    assert.equal(sim.outcomeOf(doctor.id), "DID_NOT_MEET");
    assert.equal(sim.state.stops[0]?.status, "MR_DIVERTED");
    assert.deepEqual(Object.keys(sim.state.pins), [sim.pinIdOf(next.id)], "Stop 1 clocks are gone");

    sim.advance(LEAVE_SEC * 2);
    sim.tick();
    assert.equal(ofType(sim.events, "LEFT_WITHOUT_SUBMIT").length, 0);
  });

  it("works before arrival and leaves no active stop after the last one", () => {
    const { routePlan } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    sim.divert("Clinic closed today");
    sim.divert("Doctor on leave");
    assert.equal(sim.state.activeStopId, null);
    assert.throws(() => sim.divert("again"), (err: unknown) => err instanceof TrackerInputError && err.code === "NO_ACTIVE_STOP");
  });
});

describe("End Route (EOD_AUTO_DIVERT)", () => {
  it("closes every unfinished entity with zero red alerts and stops tracking", () => {
    const doctor = doctorAt(BASE);
    const chemist = chemistAt(north(100));
    const later = doctorAt(north(5000));
    const routePlan = plan([stop(1, [doctor, chemist]), stop(2, [later])]);
    const sim = createTrackerSim(routePlan);
    sim.ping(north(10));
    sim.advance(DWELL);
    sim.tick();
    sim.resolve(doctor.id, "ON_SITE");
    sim.ping(north(-400));
    sim.advance(LEAVE_SEC - 5);

    const events = sim.end();
    assert.deepEqual(typesOf(events), ["EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT", "ROUTE_ENDED"]);
    assert.deepEqual(ofType(events, "EOD_AUTO_DIVERT").map((e) => e.entityId).sort(), [chemist.id, later.id].sort());
    assert.equal(sim.outcomeOf(doctor.id), "ON_SITE");
    assert.equal(sim.state.status, "ENDED");
    assert.deepEqual(sim.state.pins, {});
    assert.deepEqual(sim.state.stops.map((s) => s.status), ["EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT"]);

    sim.advance(LEAVE_SEC * 5);
    assert.deepEqual(sim.tick(), []);
    assert.deepEqual(sim.ping(north(-2000)), []);
    assert.deepEqual(sim.end(), [], "End Route is idempotent");
    assert.equal(ofType(sim.events, "RED_ALERT").length + ofType(sim.events, "LEFT_WITHOUT_SUBMIT").length, 0);
  });

  it("does not mutate the state it was given", () => {
    const { routePlan } = singleDoctorRoute();
    const { nextState } = startRoute(routePlan, T0, MONO0, "ANDROID");
    const snapshot = JSON.stringify(nextState);
    processLocationPing(nextState, { ...north(10), accuracyM: 5, mocked: false, timestampMs: T0 + 1000, monotonicMs: MONO0 + 1000 }, DEFAULT_TRACKER_CONFIG);
    endRoute(nextState, T0 + 2000, DAY_NOTE);
    assert.equal(JSON.stringify(nextState), snapshot);
  });
});

/* -------------------------------------------------------------------------- */
/* Pass 3.5A: GO, smart divert, ad-hoc stops, mandatory End Route note        */
/* -------------------------------------------------------------------------- */

const throwsCode = (fn: () => unknown, code: string, check: (err: TrackerInputError) => void = () => undefined) =>
  assert.throws(fn, (err: unknown) => {
    if (!(err instanceof TrackerInputError) || err.code !== code) return false;
    check(err);
    return true;
  });

/** Three single-doctor stops, 3 km apart. */
function threeStops() {
  const doctors = [doctorAt(BASE, "FRONT_DOOR", "Dr. One"), doctorAt(north(3000), "FRONT_DOOR", "Dr. Two"), doctorAt(north(6000), "FRONT_DOOR", "Dr. Three")];
  const routePlan = plan(doctors.map((doctor, index) => stop(index + 1, [doctor])));
  const sim = createTrackerSim(routePlan);
  const stopIds = sim.state.stops.map((s) => s.stopId);
  return { doctors, routePlan, sim, stopIds };
}

const stopOf = (state: TrackerState, stopId: string) => state.stops.find((s) => s.stopId === stopId)!;

describe("GO (selectActiveStop)", () => {
  it("switches away from an en-route stop and arms ONLY the chosen stop's pin", () => {
    const { sim, doctors, stopIds } = threeStops();
    assert.equal(sim.state.activeStopId, stopIds[0]);

    assert.deepEqual(typesOf(sim.go(stopIds[2]!)), ["STOP_ARMED"]);
    assert.equal(sim.state.activeStopId, stopIds[2]);
    assert.deepEqual(Object.keys(sim.state.pins), [sim.pinIdOf(doctors[2]!.id)]);
    assert.equal(stopOf(sim.state, stopIds[0]!).status, "PLANNED", "the skipped stop stays untouched");
    assert.equal(sim.outcomeOf(doctors[0]!.id), null);
    assert.deepEqual(sim.go(stopIds[2]!), [], "GO on the active stop is a no-op");

    sim.ping(north(6005));
    assert.equal(stopOf(sim.state, stopIds[2]!).status, "ARRIVED");
    assert.equal(stopOf(sim.state, stopIds[0]!).status, "PLANNED", "Stop 1 can no longer arrive: its pin is disarmed");
  });

  it("is blocked while ARRIVED with unfinished work (anti-fraud doorstep lock)", () => {
    const { sim, stopIds } = threeStops();
    sim.ping(north(10));
    assert.equal(stopOf(sim.state, stopIds[0]!).status, "ARRIVED");
    const before = sim.state;
    throwsCode(
      () => sim.go(stopIds[1]!),
      "CANNOT_SWITCH_WHILE_ARRIVED",
      (err) => assert.equal(err.message, "Finish or divert your current stop before switching to another stop."),
    );
    assert.equal(sim.state, before);
  });

  it("refuses an unknown stop and a stop whose every visit is final", () => {
    const { sim, doctors, stopIds } = threeStops();
    sim.ping(north(10));
    sim.advance(DWELL);
    sim.tick();
    sim.resolve(doctors[0]!.id, "ON_SITE");
    assert.equal(sim.state.activeStopId, stopIds[1]);
    throwsCode(() => sim.go(stopIds[0]!), "STOP_ALREADY_FINISHED");
    throwsCode(() => sim.go("00000000-0000-4000-8000-00000000ffff"), "STOP_NOT_FOUND");
  });

  it("on a diverted stop reopens only its MR_DIVERTED entities, keeps Did Not Meet, and restarts arrival + the 60 s dwell", () => {
    const doctor = doctorAt(BASE);
    const chemist = chemistAt(north(100));
    const later = doctorAt(north(5000));
    const sim = createTrackerSim(plan([stop(1, [doctor, chemist]), stop(2, [later])]));
    const [stop1, stop2] = sim.state.stops.map((s) => s.stopId) as [string, string];
    sim.ping(north(10));
    sim.advance(DWELL);
    sim.tick();
    sim.resolve(doctor.id, "DID_NOT_MEET");
    sim.divert("Chemist shop shut");
    assert.equal(sim.state.activeStopId, stop2);
    assert.equal(hasRevisitableDivertedStops(sim.state), true);

    const events = sim.go(stop1);
    assert.deepEqual(typesOf(events), ["STOP_REOPENED", "STOP_ARMED"]);
    assert.deepEqual(ofType(events, "STOP_REOPENED")[0]?.entityIds, [chemist.id]);
    assert.equal(sim.outcomeOf(doctor.id), "DID_NOT_MEET");
    assert.equal(sim.outcomeOf(chemist.id), null);
    const reopened = stopOf(sim.state, stop1);
    assert.equal(reopened.status, "PLANNED");
    assert.equal(reopened.arrivedAt, null);
    assert.deepEqual(Object.keys(sim.state.pins), [sim.pinIdOf(chemist.id)], "only the pin with reopened work is armed");
    assert.equal(sim.state.pins[sim.pinIdOf(chemist.id)]?.dwellStartedAt, null);
    assert.equal(trackerEventToOutboxItem(events[0]!), null, "reopening queues nothing: the server keeps the divert until a revisit outcome");

    sim.ping(north(100));
    assert.equal(stopOf(sim.state, stop1).status, "ARRIVED");
    sim.advance(DWELL - 1);
    sim.tick();
    assert.equal(sim.state.pins[sim.pinIdOf(chemist.id)]?.dwellUnlocked, false);
    sim.advance(1);
    assert.deepEqual(typesOf(sim.tick()), ["DWELL_UNLOCKED"]);
    sim.resolve(chemist.id, "ON_SITE");
    assert.equal(stopOf(sim.state, stop1).status, "COMPLETED");
    assert.equal(sim.state.activeStopId, stop2, "the untouched stop is armed again");
  });
});

describe("smart divert (divertActiveStop with nextStopId)", () => {
  it("jumps from Stop 1 straight to Stop 3 without diverting Stop 2", () => {
    const { sim, doctors, stopIds } = threeStops();
    const events = sim.divert("Clinic closed", stopIds[2]);
    assert.deepEqual(typesOf(events), ["MR_DIVERTED", "STOP_ARMED"]);
    assert.equal(ofType(events, "STOP_ARMED")[0]?.stopId, stopIds[2]);
    assert.equal(sim.outcomeOf(doctors[0]!.id), "MR_DIVERTED");
    assert.equal(sim.outcomeOf(doctors[1]!.id), null);
    assert.equal(stopOf(sim.state, stopIds[1]!).status, "PLANNED");
    assert.deepEqual(Object.keys(sim.state.pins), [sim.pinIdOf(doctors[2]!.id)]);
  });

  it("validates nextStopId before diverting anything", () => {
    const { sim, doctors, stopIds } = threeStops();
    const before = sim.state;
    throwsCode(() => sim.divert("Clinic closed", stopIds[0]), "INVALID_NEXT_STOP");
    throwsCode(() => sim.divert("Clinic closed", "00000000-0000-4000-8000-00000000ffff"), "INVALID_NEXT_STOP");
    assert.equal(sim.state, before);
    assert.equal(sim.outcomeOf(doctors[0]!.id), null);
  });

  it("can pick a previously diverted stop as the next stop (reopens it)", () => {
    const { sim, doctors, stopIds } = threeStops();
    sim.divert("Clinic closed");
    const events = sim.divert("Road blocked", stopIds[0]);
    assert.deepEqual(typesOf(events), ["MR_DIVERTED", "STOP_REOPENED", "STOP_ARMED"]);
    assert.equal(sim.state.activeStopId, stopIds[0]);
    assert.equal(sim.outcomeOf(doctors[0]!.id), null);
    assert.equal(sim.outcomeOf(doctors[1]!.id), "MR_DIVERTED");
  });

  it("diverting the last untouched stop disarms every pin but keeps the route open for GO / ad-hoc / End Route", () => {
    const { sim, doctors, stopIds } = threeStops();
    sim.divert("Clinic closed");
    sim.divert("Doctor on leave");
    assert.deepEqual(typesOf(sim.divert("Road blocked")), ["MR_DIVERTED"]);
    assert.equal(sim.state.activeStopId, null);
    assert.deepEqual(sim.state.pins, {});
    assert.equal(sim.state.status, "TRACKING");
    assert.equal(hasPendingStops(sim.state), false);
    assert.equal(hasRevisitableDivertedStops(sim.state), true);
    assert.equal(allStopsPermanentlyFinished(sim.state), false);

    sim.go(stopIds[1]!);
    assert.equal(sim.outcomeOf(doctors[1]!.id), null);
    assert.deepEqual(typesOf(sim.divert("Still closed")), [], "a re-divert queues no second MR_DIVERTED (the server already has it)");
    assert.equal(sim.outcomeOf(doctors[1]!.id), "MR_DIVERTED");
    assert.equal(sim.state.activeStopId, null);
  });

  it("allStopsPermanentlyFinished only once every entity is final", () => {
    const sim = createTrackerSim(plan([stop(1, [doctorAt(BASE)])]));
    assert.equal(allStopsPermanentlyFinished(sim.state), false);
    sim.ping(north(10));
    sim.advance(DWELL);
    sim.tick();
    sim.resolve(sim.state.stops[0]!.entities[0]!.entityId, "ON_SITE");
    assert.equal(allStopsPermanentlyFinished(sim.state), true);
    assert.equal(sim.state.status, "TRACKING", "the MR still ends the route themselves");
  });
});

describe("ad-hoc stops (addAdHocStop)", () => {
  it("appends an ACTIVE in-Area doctor as an ad-hoc stop and queues AD_HOC_STOP_ADDED; an en-route stop stays armed", () => {
    const { sim, stopIds } = threeStops();
    const subject = adHocSubject(north(9000));
    const input = adHocInput(subject);
    const events = sim.addAdHoc(input);

    assert.deepEqual(typesOf(events), ["AD_HOC_STOP_ADDED"]);
    assert.equal(sim.state.activeStopId, stopIds[0]);
    const added = sim.state.stops.at(-1)!;
    assert.deepEqual(
      { stopId: added.stopId, sequence: added.sequence, isAdHoc: added.isAdHoc, status: added.status },
      { stopId: input.stopId, sequence: 4, isAdHoc: true, status: "PLANNED" },
    );
    assert.deepEqual(added.entities.map((e) => [e.entityId, e.subjectId, e.pinId]), [[input.targetId, subject.entityId, `FRONT_DOOR:${subject.entityId}`]]);
    assert.equal(hasPendingStops(sim.state), true);

    assert.deepEqual(trackerEventToOutboxItem(events[0]!), {
      event_type: "AD_HOC_STOP_ADDED",
      occurred_at: new Date(sim.wallMs).toISOString(),
      payload: {
        route_plan_id: sim.state.routePlanId,
        route_plan_stop_id: input.stopId,
        targets: [{ route_stop_target_id: input.targetId, target_type: "DOCTOR", doctor_id: subject.entityId, is_linked_chemist: false }],
      },
    });
  });

  it("is armed at once when no stop is armed", () => {
    const sim = createTrackerSim(plan([stop(1, [doctorAt(BASE)])]));
    sim.divert("Clinic closed");
    assert.equal(sim.state.activeStopId, null);
    const subject = adHocSubject(north(2000));
    const input = adHocInput(subject);
    assert.deepEqual(typesOf(sim.addAdHoc(input)), ["AD_HOC_STOP_ADDED", "STOP_ARMED"]);
    assert.equal(sim.state.activeStopId, input.stopId);
    assert.deepEqual(Object.keys(sim.state.pins), [`FRONT_DOOR:${subject.entityId}`]);
  });

  it("activateNow switches away from an en-route stop, but never breaks the ARRIVED doorstep lock", () => {
    const enRoute = threeStops();
    const now = adHocInput(adHocSubject(north(9000)));
    assert.deepEqual(typesOf(enRoute.sim.addAdHoc(now, { activateNow: true })), ["AD_HOC_STOP_ADDED", "STOP_ARMED"]);
    assert.equal(enRoute.sim.state.activeStopId, now.stopId);

    const arrived = threeStops();
    arrived.sim.ping(north(10));
    const later = adHocInput(adHocSubject(north(9000)));
    assert.deepEqual(typesOf(arrived.sim.addAdHoc(later, { activateNow: true })), ["AD_HOC_STOP_ADDED"]);
    assert.equal(arrived.sim.state.activeStopId, arrived.stopIds[0], "appended, but the arrived stop stays armed");
    assert.equal(arrived.sim.state.stops.length, 4);
  });

  it("accepts only ACTIVE doctors / chemists of the MR's assigned Areas, on an open route", () => {
    const { sim } = threeStops();
    const before = sim.state;
    throwsCode(
      () => sim.addAdHoc(adHocInput(adHocSubject(north(9000), { status: "PENDING_APPROVAL" }))),
      "AD_HOC_NOT_ACTIVE",
      (err) => assert.equal(err.message, TRACKER_INPUT_MESSAGES.AD_HOC_NOT_ACTIVE),
    );
    assert.equal(TRACKER_INPUT_MESSAGES.AD_HOC_NOT_ACTIVE, "Only approved active doctors and chemists can be added to a route.");
    throwsCode(() => sim.addAdHoc(adHocInput(adHocSubject(north(9000), { status: "INACTIVE" }))), "AD_HOC_NOT_ACTIVE");
    throwsCode(() => sim.addAdHoc(adHocInput(adHocSubject(north(9000), { areaId: OTHER_AREA_ID }))), "AD_HOC_OUT_OF_AREA");
    throwsCode(() => sim.addAdHoc(adHocInput(adHocSubject(north(9000), { areaId: null }))), "AD_HOC_OUT_OF_AREA");
    assert.equal(sim.state, before);

    sim.end();
    throwsCode(() => sim.addAdHoc(adHocInput(adHocSubject(north(9000)))), "ROUTE_ENDED");
  });

  it("refuses a doctor already on today's route: ALREADY_ON_ROUTE_DIVERTED (with its stop, for a 1-tap GO) or ALREADY_ON_ROUTE", () => {
    const { sim, doctors, stopIds } = threeStops();
    sim.divert("Clinic closed");
    const subjectOf = (index: number) => adHocSubject(north(9000), { entityId: doctors[index]!.doctor_id! });
    throwsCode(
      () => sim.addAdHoc(adHocInput(subjectOf(0))),
      "ALREADY_ON_ROUTE_DIVERTED",
      (err) => assert.equal(err.stopId, stopIds[0]),
    );
    throwsCode(
      () => sim.addAdHoc(adHocInput(subjectOf(1))),
      "ALREADY_ON_ROUTE",
      (err) => assert.equal(err.stopId, stopIds[1]),
    );

    const walkIn = adHocSubject(north(9000));
    sim.addAdHoc(adHocInput(walkIn));
    throwsCode(() => sim.addAdHoc(adHocInput(walkIn)), "ALREADY_ON_ROUTE");
  });

  it("adds a doctor with its linked chemist as one stop with two pins; both must be ACTIVE", () => {
    const { sim } = threeStops();
    const doctor = adHocSubject(north(9000));
    const chemist = adHocSubject(north(9030), { entityType: "CHEMIST", name: "Walk-in Pharmacy" });
    throwsCode(
      () => sim.addAdHoc(adHocInput(doctor, { linkedChemist: { targetId: "00000000-0000-4000-8000-0000000c0001", entity: { ...chemist, status: "PENDING_APPROVAL" } } })),
      "AD_HOC_NOT_ACTIVE",
    );
    throwsCode(() => sim.addAdHoc(adHocInput(chemist, { linkedChemist: { targetId: "00000000-0000-4000-8000-0000000c0002", entity: doctor } })), "INVALID_AD_HOC_STOP");

    const input = adHocInput(doctor, { linkedChemist: { targetId: "00000000-0000-4000-8000-0000000c0003", entity: chemist } });
    const [event] = sim.addAdHoc(input);
    const added = sim.state.stops.at(-1)!;
    assert.deepEqual(added.pins.map((p) => p.pinId), [`FRONT_DOOR:${doctor.entityId}`, `CHEMIST:${chemist.entityId}`]);
    assert.deepEqual(trackerEventToOutboxItem(event!)?.payload, {
      route_plan_id: sim.state.routePlanId,
      route_plan_stop_id: input.stopId,
      targets: [
        { route_stop_target_id: input.targetId, target_type: "DOCTOR", doctor_id: doctor.entityId, is_linked_chemist: false },
        { route_stop_target_id: "00000000-0000-4000-8000-0000000c0003", target_type: "CHEMIST", chemist_id: chemist.entityId, is_linked_chemist: true },
      ],
    });
    assert.equal(AREA_ID, input.areaIds[0]);
  });
});

describe("End Route with the mandatory day note", () => {
  it("refuses an empty, 4-character or whitespace-padded short note and keeps tracking", () => {
    const { sim } = threeStops();
    for (const note of ["", "abcd", "   ab  ", "      "]) {
      throwsCode(
        () => sim.end(note),
        "EOD_NOTE_TOO_SHORT",
        (err) => assert.equal(err.message, "Please write at least 5 characters about your day for your ASM before ending your route."),
      );
    }
    assert.equal(sim.state.status, "TRACKING");
    assert.notDeepEqual(sim.state.pins, {});
  });

  it("keeps MR_DIVERTED, closes only untouched work as EOD_AUTO_DIVERT with zero Red Alerts and queues ROUTE_ENDED last with the trimmed note", () => {
    const diverted = doctorAt(BASE, "FRONT_DOOR", "Dr. Diverted");
    const met = doctorAt(north(3000), "FRONT_DOOR", "Dr. Met");
    const chemist = chemistAt(north(3100));
    const untouched = doctorAt(north(6000), "FRONT_DOOR", "Dr. Untouched");
    const sim = createTrackerSim(plan([stop(1, [diverted]), stop(2, [met, chemist]), stop(3, [untouched])]));
    sim.divert("Clinic closed");
    sim.ping(north(3005));
    sim.advance(DWELL);
    sim.tick();
    sim.resolve(met.id, "ON_SITE");
    sim.ping(north(3500));

    const events = sim.end("  Long day: Andheri covered, Dr. Met wants samples.  ");
    assert.deepEqual(typesOf(events), ["EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT", "ROUTE_ENDED"]);
    assert.deepEqual(ofType(events, "EOD_AUTO_DIVERT").map((e) => e.entityId), [chemist.id, untouched.id]);
    assert.equal(sim.outcomeOf(diverted.id), "MR_DIVERTED");
    assert.equal(sim.outcomeOf(met.id), "ON_SITE");
    assert.deepEqual(sim.state.stops.map((s) => s.status), ["MR_DIVERTED", "EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT"]);
    assert.equal(sim.state.eodNote, "Long day: Andheri covered, Dr. Met wants samples.");
    assert.equal(ofType(sim.events, "RED_ALERT").length + ofType(sim.events, "LEFT_WITHOUT_SUBMIT").length, 0);

    assert.deepEqual(trackerEventToOutboxItem(events.at(-1)!), {
      event_type: "ROUTE_ENDED",
      occurred_at: new Date(sim.wallMs).toISOString(),
      payload: { route_plan_id: sim.state.routePlanId, eod_note: "Long day: Andheri covered, Dr. Met wants samples." },
    });
  });

  it("a reopened but unworked diverted stop goes back to MR_DIVERTED, with no second closing item", () => {
    const { sim, doctors, stopIds } = threeStops();
    sim.divert("Clinic closed");
    sim.go(stopIds[0]!);
    const events = sim.end();
    assert.deepEqual(typesOf(events), ["EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT", "ROUTE_ENDED"]);
    assert.equal(sim.outcomeOf(doctors[0]!.id), "MR_DIVERTED");
    assert.equal(stopOf(sim.state, stopIds[0]!).status, "MR_DIVERTED");
  });

  it("abandonRoute (a different plan started) closes the route locally without ROUTE_ENDED", () => {
    const { sim } = threeStops();
    const { nextState, events } = abandonRoute(sim.state, sim.wallMs);
    assert.deepEqual(typesOf(events), ["EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT"]);
    assert.equal(nextState.status, "ENDED");
    assert.equal(nextState.eodNote, null);
  });
});

describe("persisted tracker state compatibility", () => {
  it("a tracker_state row saved before Pass 3.5A still loads, with safe defaults for the new fields", () => {
    const { sim } = threeStops();
    const legacy = JSON.parse(JSON.stringify(sim.state)) as Record<string, unknown> & { stops: Record<string, unknown>[] };
    delete legacy.eodNote;
    for (const s of legacy.stops) {
      delete s.isAdHoc;
      for (const entity of s.entities as Record<string, unknown>[]) {
        delete entity.subjectId;
        delete entity.facilityName;
        delete entity.isLinkedChemist;
        delete entity.reopenedFrom;
      }
    }
    const parsed = TrackerStateSchema.parse(legacy);
    assert.equal(parsed.eodNote, null);
    assert.equal(parsed.stops[0]?.isAdHoc, false);
    assert.deepEqual(
      { subjectId: parsed.stops[0]?.entities[0]?.subjectId, reopenedFrom: parsed.stops[0]?.entities[0]?.reopenedFrom },
      { subjectId: null, reopenedFrom: null },
    );
  });
});
