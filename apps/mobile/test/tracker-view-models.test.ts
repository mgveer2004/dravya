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
  buildDivertTargetOptions,
  buildEndRouteSummary,
  buildLiveRouteViewModel,
  buildModalHubViewModel,
  buildStopAdvanceMessage,
  composeReason,
  deriveTrackerFeedback,
  divertCtaLabel,
  formatStopTargetLabel,
  groupStopRows,
  RESOLVED_BADGES,
  resolveRouteSheetMode,
  routeTrackingStatus,
  SNIPER_MESSAGES,
  sniperOutcomeCopy,
  switchLockReason,
  TRACKER_COPY,
  validateEodNote,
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
    it(`${platform}: EN_ROUTE keeps Visit Complete disabled with "Within ${radius}m to unlock"`, () => {
      const { sim, now } = simulate(threeStops().routePlan, { platform });
      const vm = buildLiveRouteViewModel(sim.state, CONFIG, now());
      assert.equal(vm.phase, "EN_ROUTE");
      assert.equal(vm.sheetMode, "ACTIVE_STOP");
      assert.equal(vm.visitCompleteEnabled, false);
      assert.equal(vm.visitCompleteLabel, `Within ${radius}m to unlock`);
      assert.deepEqual(vm.statusPill, { label: "Driving · Dr. One", tone: "brand" });
      assert.equal(vm.activeStop?.title, "Dr. One");
      assert.equal(vm.activeStop?.progressLabel, "1 of 3");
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
    assert.deepEqual(vm.statusPill, { label: "Arrived · Dr. One", tone: "success" });
    assert.equal(vm.activeStop?.arrived, true);
    assert.equal(vm.activeStop?.distanceLabel, "Within 120m");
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
        [3, "UPCOMING_PLANNED", null, "neutral"],
      ],
    );
    assert.deepEqual(vm.focus, [north(5000)], "the camera frames the armed stop");
    assert.equal(vm.activeStop?.progressLabel, "2 of 3");
    assert.deepEqual(
      vm.stops.map((row) => [row.number, row.status.label, row.active]),
      [
        [1, "Completed", false],
        [2, "Active", true],
        [3, "Planned", false],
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

  it("a diverted last stop leaves the route open for a revisit (not All Done); ENDED after End Route", () => {
    const doctor = doctorAt(BASE, "FRONT_DOOR", "Dr. Solo");
    const { sim, now } = simulate(plan([stop(1, [doctor])]));
    sim.divert("Clinic Closed");
    const skipped = buildLiveRouteViewModel(sim.state, CONFIG, now());
    assert.equal(skipped.phase, "ALL_STOPS_DONE");
    assert.equal(skipped.sheetMode, "REVISIT_SKIPPED");
    assert.deepEqual(skipped.statusPill, { label: "Skipped stops · 1 to revisit", tone: "warning" });
    assert.equal(skipped.activeStop, null);
    assert.equal(skipped.divertEnabled, false);

    sim.end();
    const ended = buildLiveRouteViewModel(sim.state, CONFIG, now());
    assert.equal(ended.phase, "ENDED");
    assert.equal(ended.sheetMode, "ENDED");
  });

  it("shows the Joint Visit chip only on a joint visit day", () => {
    const { routePlan } = threeStops();
    const { sim, now } = simulate(routePlan);
    assert.equal(buildLiveRouteViewModel(sim.state, CONFIG, now(), routePlan).jointVisitDay, false);
    assert.equal(buildLiveRouteViewModel(sim.state, CONFIG, now(), { ...routePlan, is_joint_visit_day: true }).jointVisitDay, true);
  });
});

/** Four Front Door stops 5 km apart: Dr. A, Dr. B, Dr. C, Dr. D. */
function fourStops() {
  const doctors = ["Dr. A", "Dr. B", "Dr. C", "Dr. D"].map((name, index) => doctorAt(north(index * 5000), "FRONT_DOOR", name));
  return { doctors, routePlan: plan(doctors.map((doctor, index) => stop(index + 1, [doctor]))) };
}

describe("Pass 3.5B: real target names", () => {
  it("names a stop by its doctor, `+N` when several share it, or the hospital of a multi-doctor Main Gate", () => {
    const solo = doctorAt(BASE, "FRONT_DOOR", "Dr. Ananya Sharma");
    const shared = doctorAt(north(3000), "FRONT_DOOR", "Dr. Vikram Rao");
    const sharedChemist = chemistAt(north(3050), "Rao Medicals");
    const gateA = doctorAt(north(6000), "MAIN_GATE", "Dr. Gate A");
    const gateB = doctorAt(north(6000), "MAIN_GATE", "Dr. Gate B");
    gateA.clinic_name = "City Care Hospital";
    gateB.clinic_name = "City Care Hospital";
    const { sim } = simulate(plan([stop(1, [solo]), stop(2, [shared, sharedChemist]), stop(3, [gateA, gateB])]));
    assert.deepEqual(
      sim.state.stops.map((routeStop) => formatStopTargetLabel(routeStop)),
      ["Dr. Ananya Sharma", "Dr. Vikram Rao +1", "City Care Hospital"],
    );
  });

  it("status pill: Driving · <hospital>, Arrived · <doctor>, then Skipped stops · N to revisit", () => {
    const gateA = doctorAt(BASE, "MAIN_GATE", "Dr. Gate A");
    const gateB = doctorAt(BASE, "MAIN_GATE", "Dr. Gate B");
    gateA.clinic_name = "City Care Hospital";
    gateB.clinic_name = "City Care Hospital";
    const { sim, now } = simulate(plan([stop(1, [gateA, gateB]), stop(2, [doctorAt(north(5000), "FRONT_DOOR", "Dr. Ananya Sharma")])]));
    const pill = () => buildLiveRouteViewModel(sim.state, CONFIG, now()).statusPill;

    assert.deepEqual(pill(), { label: "Driving · City Care Hospital", tone: "brand" });
    sim.divert("Clinic Closed");
    sim.ping(north(5010));
    assert.deepEqual(pill(), { label: "Arrived · Dr. Ananya Sharma", tone: "success" });
    sim.divert("Doctor Unavailable");
    assert.deepEqual(pill(), { label: "Skipped stops · 2 to revisit", tone: "warning" });
  });

  it("status pill reads `All visits completed` only once every visit is final", () => {
    const doctor = doctorAt(BASE, "FRONT_DOOR", "Dr. Solo");
    const { sim, now, advance } = simulate(plan([stop(1, [doctor])]));
    sim.ping(north(10));
    advance(DWELL);
    sim.tick();
    sim.resolve(doctor.id, "ON_SITE");
    const vm = buildLiveRouteViewModel(sim.state, CONFIG, now());
    assert.deepEqual(vm.statusPill, { label: "All visits completed", tone: "success" });
    assert.equal(vm.sheetMode, "ALL_DONE");
  });
});

describe("Pass 3.5B: map pins and GO", () => {
  it("labels every pin with its real name and Active / Planned / Skipped / Done (never a bare number)", () => {
    const { doctors, routePlan } = fourStops();
    const { sim, now, advance } = simulate(routePlan);
    sim.ping(north(10));
    advance(DWELL);
    sim.tick();
    sim.resolve(doctors[0]!.id, "ON_SITE");
    sim.divert("Doctor Refused");

    const vm = buildLiveRouteViewModel(sim.state, CONFIG, now());
    assert.deepEqual(
      vm.pins.map((pin) => [pin.label, pin.sublabel, pin.category]),
      [
        ["Dr. A", "Done", "COMPLETED"],
        ["Dr. B", "Skipped", "DIVERTED_REVISIT"],
        ["Dr. C", "Active", "ACTIVE_ARMED"],
        ["Dr. D", "Planned", "UPCOMING_PLANNED"],
      ],
    );
    assert.ok(vm.pins.every((pin) => !/^\d+$/.test(pin.label)));
    assert.deepEqual(
      groupStopRows(vm.stops).map((section) => [section.title, section.rows.map((row) => row.title)]),
      [
        ["Active now", ["Dr. C"]],
        ["Planned", ["Dr. D"]],
        ["Skipped · revisit", ["Dr. B"]],
        ["Completed", ["Dr. A"]],
      ],
    );
  });

  it("canGoNow is true while EN_ROUTE and false with the exact reason while ARRIVED with open visits", () => {
    const { sim, now } = simulate(threeStops().routePlan);
    const goState = () => buildLiveRouteViewModel(sim.state, CONFIG, now()).pins.map((pin) => [pin.label, pin.canGoNow, pin.goBlockedReason]);

    assert.deepEqual(goState(), [
      ["Dr. One", false, null],
      ["Dr. Two", true, null],
      ["Dr. Three", true, null],
    ]);
    assert.equal(switchLockReason(sim.state), null);

    sim.ping(north(10));
    const blocked = "Finish or divert your current stop first";
    assert.deepEqual(goState(), [
      ["Dr. One", false, null],
      ["Dr. Two", false, blocked],
      ["Dr. Three", false, blocked],
    ]);
    const vm = buildLiveRouteViewModel(sim.state, CONFIG, now());
    assert.equal(vm.switchLockReason, blocked);
    assert.ok(vm.stops.every((row) => !row.canGo));
  });

  it("with nothing armed every skipped stop can be GO'd at once, and GO reopens it", () => {
    const { sim, now } = simulate(plan([stop(1, [doctorAt(BASE, "FRONT_DOOR", "Dr. One")]), stop(2, [doctorAt(north(5000), "FRONT_DOOR", "Dr. Two")])]));
    sim.divert("Clinic Closed");
    sim.divert("Road / Access Issue");
    const vm = buildLiveRouteViewModel(sim.state, CONFIG, now());
    assert.equal(sim.state.activeStopId, null);
    assert.ok(vm.pins.every((pin) => pin.canGoNow && pin.goBlockedReason === null));
    assert.deepEqual(vm.revisitStops.map((row) => [row.title, row.category, row.canGo]), [
      ["Dr. One", "DIVERTED_REVISIT", true],
      ["Dr. Two", "DIVERTED_REVISIT", true],
    ]);

    sim.go(vm.revisitStops[1]!.stopId);
    assert.equal(resolveRouteSheetMode(sim.state), "ACTIVE_STOP");
    assert.equal(buildLiveRouteViewModel(sim.state, CONFIG, now()).statusPill.label, "Driving · Dr. Two");
  });
});

describe("Pass 3.5B: target-pick divert", () => {
  it("excludes the active stop, lists planned stops before skipped ones and pre-selects the next planned stop", () => {
    const { sim } = simulate(fourStops().routePlan);
    const [a, b, c, d] = sim.state.stops.map((routeStop) => routeStop.stopId);
    sim.divert("Clinic Closed", c);
    assert.equal(sim.state.activeStopId, c);

    const targets = buildDivertTargetOptions(sim.state);
    assert.deepEqual(
      targets.options.map((option) => [option.stopId, option.label, option.kind, option.badge.label]),
      [
        [b, "Dr. B", "PLANNED", "Planned"],
        [d, "Dr. D", "PLANNED", "Planned"],
        [a, "Dr. A", "SKIPPED", "Skipped"],
      ],
    );
    assert.equal(targets.defaultStopId, b);
    assert.equal(targets.allowNoTarget, false);
    assert.equal(divertCtaLabel(targets.options[1]!), "Divert & Go to Dr. D");
    assert.equal(divertCtaLabel(null), "Confirm Divert");

    sim.divert("Doctor Refused", d);
    assert.equal(sim.state.activeStopId, d, "the MR can jump past the next planned stop");
  });

  it("offers `Decide later` only when no planned stop is left", () => {
    const { sim } = simulate(plan([stop(1, [doctorAt(BASE, "FRONT_DOOR", "Dr. One")]), stop(2, [doctorAt(north(5000), "FRONT_DOOR", "Dr. Two")])]));
    sim.divert("Clinic Closed");
    const targets = buildDivertTargetOptions(sim.state);
    assert.deepEqual(targets.options.map((option) => [option.label, option.kind]), [["Dr. One", "SKIPPED"]]);
    assert.equal(targets.defaultStopId, null);
    assert.equal(targets.allowNoTarget, true);
  });
});

describe("Pass 3.5B: bottom-sheet mode", () => {
  it("REVISIT_SKIPPED (never ALL_DONE) while only MR_DIVERTED stops remain; ALL_DONE once every visit is final", () => {
    const one = doctorAt(BASE, "FRONT_DOOR", "Dr. One");
    const two = doctorAt(north(5000), "FRONT_DOOR", "Dr. Two");
    const { sim, advance } = simulate(plan([stop(1, [one]), stop(2, [two])]));
    assert.equal(resolveRouteSheetMode(sim.state), "ACTIVE_STOP");

    sim.ping(north(10));
    advance(DWELL);
    sim.tick();
    sim.resolve(one.id, "ON_SITE");
    const twoStopId = sim.state.activeStopId!;
    sim.divert("Clinic Closed");
    assert.equal(resolveRouteSheetMode(sim.state), "REVISIT_SKIPPED");

    sim.go(twoStopId);
    sim.ping(north(5010));
    advance(DWELL);
    sim.tick();
    sim.resolve(two.id, "ON_SITE");
    assert.equal(resolveRouteSheetMode(sim.state), "ALL_DONE");

    sim.end();
    assert.equal(resolveRouteSheetMode(sim.state), "ENDED");
  });
});

describe("Pass 3.5B: mandatory end-of-day note", () => {
  it("rejects blank and short notes with a live counter, and accepts 5+ trimmed characters", () => {
    for (const [note, length] of [
      ["", 0],
      ["   ", 0],
      ["abcd", 4],
      ["Good ", 4],
    ] as const) {
      assert.deepEqual(validateEodNote(note), { trimmedLength: length, minLength: 5, isValid: false, helperText: `${length} / 5 characters minimum` }, JSON.stringify(note));
    }
    assert.deepEqual(validateEodNote("Good day"), { trimmedLength: 8, minLength: 5, isValid: true, helperText: "Ready to send to your ASM" });
    assert.equal(validateEodNote("  Hello  ").isValid, true);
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
    assert.equal(buildStopAdvanceMessage(sim.state, firstStopId), "Dr. One done — heading to Dr. Two");

    const secondStopId = sim.state.activeStopId!;
    sim.divert("Road / Access Issue");
    assert.equal(buildStopAdvanceMessage(sim.state, secondStopId), "Dr. Two diverted — heading to Dr. Three");
    const thirdStopId = sim.state.activeStopId!;
    sim.divert("Clinic Closed");
    assert.equal(buildStopAdvanceMessage(sim.state, thirdStopId), "Dr. Three diverted — revisit a skipped stop or End Route");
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

    assert.deepEqual(deriveTrackerFeedback(arrived, sim.state), [{ kind: "ARRIVED", message: "Arrived at Dr. D." }]);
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
    assert.equal(TRACKER_COPY.eodReassurance, "Unfinished planned stops will close as end-of-day with no Red Alert.");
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
