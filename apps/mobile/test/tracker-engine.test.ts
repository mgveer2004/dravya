import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_TRACKER_CONFIG, trackerConfigFromSettings } from "../src/features/tracker/config";
import { TrackerInputError, endRoute, processLocationPing, startRoute } from "../src/features/tracker/engine";
import { SNIPER_MESSAGES } from "../src/features/tracker/sniper";
import { plan, stop } from "./support/home-fixtures";
import { BASE, T0, MONO0, chemistAt, createTrackerSim, doctorAt, north, ofType, typesOf } from "./support/tracker-fixtures";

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
  it("drops a mocked fix before it can arrive, start a dwell, save or expire a watermark", () => {
    const { routePlan, doctor } = singleDoctorRoute();
    const sim = createTrackerSim(routePlan);
    const before = sim.state;
    assert.deepEqual(sim.ping(BASE, { mocked: true }), []);
    assert.equal(sim.state, before, "state is returned untouched");
    sim.advance(DWELL * 3);
    sim.ping(BASE, { mocked: true, accuracyM: 3 });
    sim.tick();
    assert.equal(sim.state.stops[0]?.status, "PLANNED");
    assert.equal(sim.state.lastFix, null);
    assert.equal(sim.state.pins[sim.pinIdOf(doctor.id)]?.dwellStartedAt, null);
    assert.equal(sim.state.pins[sim.pinIdOf(doctor.id)]?.watermark, null);
  });

  it("never lets a mocked fix expire a watermark, start a red clock or pass the Sniper Ping", () => {
    const { sim, pinId } = unlockedDoctor();
    const watermark = sim.state.pins[pinId]?.watermark;
    assert.ok(watermark);
    sim.ping(north(400), { mocked: true, accuracyM: 3 });
    assert.deepEqual(sim.state.pins[pinId]?.watermark, watermark);
    assert.equal(sim.state.pins[pinId]?.redStartedAt, null);
    const verdict = sim.sniper(pinId, north(5), { mocked: true, accuracyM: 3 });
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.allowed ? null : verdict.code, "MOCK_LOCATION");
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

    assert.deepEqual(typesOf(sim.ping(north(5), { accuracyM: 350 })), ["LOCATION_PING"]);
    assert.equal(sim.state.pins[sim.pinIdOf(doctor.id)]?.dwellStartedAt, null);
    assert.deepEqual(typesOf(sim.ping(north(5), { accuracyM: 100 })), ["LOCATION_PING", "DWELL_STARTED"], "exactly 100m still counts");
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
    assert.deepEqual(typesOf(events), ["EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT"]);
    assert.deepEqual(events.map((e) => ("entityId" in e ? e.entityId : null)).sort(), [chemist.id, later.id].sort());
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
    endRoute(nextState, T0 + 2000);
    assert.equal(JSON.stringify(nextState), snapshot);
  });
});
