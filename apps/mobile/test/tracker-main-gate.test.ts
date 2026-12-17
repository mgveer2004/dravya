import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_TRACKER_CONFIG } from "../src/features/tracker/config";
import { visitSubmissionToOutboxItem } from "../src/features/tracker/outbox-mappers";
import { TrackerStateSchema } from "../src/features/tracker/types";
import { buildModalHubViewModel, buildStopAdvanceMessage } from "../src/features/tracker/view-models";
import { plan, stop } from "./support/home-fixtures";
import { adHocInput, adHocSubject, BASE, chemistAt, createTrackerSim, doctorAt, MONO0, north, ofType, typesOf } from "./support/tracker-fixtures";

const CONFIG = DEFAULT_TRACKER_CONFIG;
const DWELL = CONFIG.doorstepDwellSec;
const LEAVE_SEC = CONFIG.leaveDurationSec;

const gateDoctor = (name: string) => doctorAt(BASE, "MAIN_GATE", name);

type Sim = ReturnType<typeof createTrackerSim>;

/** Arrives at the gate, waits out the one 60 s dwell and returns the shared gate pinId. */
function dwellAtGate(sim: Sim, entityId: string): string {
  sim.ping(north(10));
  sim.advance(DWELL);
  sim.tick();
  const pinId = sim.pinIdOf(entityId);
  assert.equal(sim.state.pins[pinId]?.dwellUnlocked, true);
  return pinId;
}

/** The VISIT_SUBMISSION row a passed Sniper Ping at the gate would queue (online or offline, the row is the same). */
function submissionFor(sim: Sim, entityId: string, pinId: string) {
  const fix = sim.fix(north(8));
  const evaluation = sim.sniper(pinId, north(8));
  assert.equal(evaluation.allowed, true, `${entityId} must pass the Sniper Ping`);
  if (!evaluation.allowed) throw new Error("unreachable");
  const elapsed = sim.state.clock.elapsedMs;
  return visitSubmissionToOutboxItem({
    state: sim.state,
    entityId,
    outcome: evaluation.mode,
    evaluation,
    fix,
    now: { timestampMs: sim.wallMs, monotonicMs: MONO0 + elapsed },
  });
}

describe("MAIN_GATE shared dwell: one stop with several doctors", () => {
  it("one 60 s dwell unlocks all three doctors, and submitting the 1st or 2nd never re-locks the rest", () => {
    const doctors = [gateDoctor("Dr. Meera"), gateDoctor("Dr. Arjun"), gateDoctor("Dr. Kavya")];
    const later = doctorAt(north(5000), "FRONT_DOOR", "Dr. Later");
    const routePlan = plan([stop(1, doctors), stop(2, [later])]);
    const sim = createTrackerSim(routePlan);
    const gatePin = dwellAtGate(sim, doctors[0]!.id);

    assert.equal(ofType(sim.events, "DWELL_STARTED").length, 1, "exactly one doorstep clock for the whole gate");
    const unlocked = ofType(sim.events, "DWELL_UNLOCKED");
    assert.equal(unlocked.length, 1);
    assert.deepEqual([...unlocked[0]!.entityIds].sort(), doctors.map((d) => d.id).sort());

    const items: ReturnType<typeof submissionFor>[] = [];
    for (const [index, doctor] of doctors.entries()) {
      const hub = buildModalHubViewModel(sim.state, CONFIG, MONO0 + sim.state.clock.elapsedMs, routePlan);
      for (const open of doctors.slice(index)) {
        const row = hub.rows.find((candidate) => candidate.entityId === open.id);
        assert.equal(row?.state, "UNLOCKED", `${open.name} stays unlocked after ${index} submit(s)`);
        assert.equal(row?.actionsEnabled, true);
      }
      items.push(submissionFor(sim, doctor.id, gatePin));
      sim.resolve(doctor.id, index === 1 ? "DID_NOT_MEET" : "ON_SITE");
    }

    assert.equal(ofType(sim.events, "DWELL_STARTED").length, 1, "no second dwell was ever needed");
    assert.deepEqual(
      items.map((item) => (item.payload as { route_stop_target_id: string }).route_stop_target_id),
      doctors.map((d) => d.id),
      "one VISIT_SUBMISSION per doctor, each keyed by its own route_stop_target_id",
    );
    assert.equal(sim.state.stops[0]?.status, "COMPLETED");
    assert.equal(sim.state.activeStopId, routePlan.stops[1]?.id);
  });
});

describe("MAIN_GATE shared dwell: doctors of one gate planned as separate stops", () => {
  /** The ASM planned each gate doctor as its own stop (POST /api/routes allows it), then a far Front Door clinic. */
  function splitGateRoute() {
    const doctors = [gateDoctor("Dr. Meera"), gateDoctor("Dr. Arjun"), gateDoctor("Dr. Kavya")];
    const later = doctorAt(north(5000), "FRONT_DOOR", "Dr. Later");
    const routePlan = plan([...doctors.map((doctor, index) => stop(index + 1, [doctor])), stop(4, [later])]);
    return { doctors, later, routePlan };
  }

  it("submitting the 1st doctor hands the unlocked gate to the next stop: ARRIVED at once, no second dwell", () => {
    const { doctors, later, routePlan } = splitGateRoute();
    const sim = createTrackerSim(routePlan);
    const gatePin = dwellAtGate(sim, doctors[0]!.id);
    assert.equal(sim.pinIdOf(doctors[1]!.id), gatePin, "every gate doctor shares one pinId across stops");

    const handoff = sim.resolve(doctors[0]!.id, "ON_SITE");
    assert.deepEqual(typesOf(handoff), ["ENTITY_RESOLVED", "STOP_ARMED", "ARRIVED", "DWELL_UNLOCKED"]);
    assert.equal(sim.state.activeStopId, routePlan.stops[1]?.id);
    assert.equal(sim.state.stops[1]?.status, "ARRIVED");
    assert.equal(sim.state.pins[gatePin]?.dwellUnlocked, true);
    assert.deepEqual(ofType(handoff, "DWELL_UNLOCKED")[0]?.entityIds, [doctors[1]!.id]);
    assert.equal(buildStopAdvanceMessage(sim.state, routePlan.stops[0]!.id), "Dr. Meera done — Dr. Arjun is next at this gate");

    const second = submissionFor(sim, doctors[1]!.id, gatePin);
    sim.resolve(doctors[1]!.id, "DID_NOT_MEET");
    const third = submissionFor(sim, doctors[2]!.id, gatePin);
    sim.resolve(doctors[2]!.id, "ON_SITE");

    assert.equal(ofType(sim.events, "DWELL_STARTED").length, 1, "one doorstep dwell for the whole gate");
    assert.equal((second.payload as { route_stop_target_id: string }).route_stop_target_id, doctors[1]!.id);
    assert.equal((third.payload as { route_stop_target_id: string }).route_stop_target_id, doctors[2]!.id);
    assert.ok((second.payload as { arrived_at?: string }).arrived_at, "the carried stop reports its own arrival");

    assert.equal(sim.state.activeStopId, routePlan.stops[3]?.id);
    assert.equal(sim.state.stops[3]?.status, "PLANNED", "a different facility never inherits the gate");
    assert.equal(sim.state.pins[sim.pinIdOf(later.id)]?.dwellUnlocked, false);
  });

  it("the carried state survives an app kill (persisted TrackerState re-validates)", () => {
    const { doctors, routePlan } = splitGateRoute();
    const sim = createTrackerSim(routePlan);
    const gatePin = dwellAtGate(sim, doctors[0]!.id);
    sim.resolve(doctors[0]!.id, "ON_SITE");
    const reloaded = TrackerStateSchema.parse(JSON.parse(JSON.stringify(sim.state)));
    assert.equal(reloaded.stops[1]?.status, "ARRIVED");
    assert.equal(reloaded.pins[gatePin]?.dwellUnlocked, true);
  });

  it("a same-gate stop later in the route is armed before the stops in between", () => {
    const meera = gateDoctor("Dr. Meera");
    const elsewhere = doctorAt(north(5000), "FRONT_DOOR", "Dr. Elsewhere");
    const arjun = gateDoctor("Dr. Arjun");
    const routePlan = plan([stop(1, [meera]), stop(2, [elsewhere]), stop(3, [arjun])]);
    const sim = createTrackerSim(routePlan);
    dwellAtGate(sim, meera.id);
    sim.resolve(meera.id, "ON_SITE");
    assert.equal(sim.state.activeStopId, routePlan.stops[2]?.id);
    assert.equal(sim.state.stops[2]?.status, "ARRIVED");
    sim.resolve(arjun.id, "ON_SITE");
    assert.equal(sim.state.activeStopId, routePlan.stops[1]?.id, "then the route order resumes");
    assert.equal(sim.state.stops[1]?.status, "PLANNED");
  });

  it("diverting the doctors left at the gate still hands the dwell to the next stop on the same gate", () => {
    const { doctors, routePlan } = splitGateRoute();
    const sim = createTrackerSim(routePlan);
    const gatePin = dwellAtGate(sim, doctors[0]!.id);
    sim.divert("Doctor Unavailable");
    assert.equal(sim.state.activeStopId, routePlan.stops[1]?.id);
    assert.equal(sim.state.stops[1]?.status, "ARRIVED");
    assert.equal(sim.state.pins[gatePin]?.dwellUnlocked, true);
  });

  it("a gate dwell still counting down carries over and finishes on the next stop without restarting", () => {
    const { doctors, routePlan } = splitGateRoute();
    const sim = createTrackerSim(routePlan);
    sim.ping(north(10));
    sim.advance(20);
    sim.tick();
    sim.divert("Doctor Unavailable");
    const gatePin = sim.pinIdOf(doctors[1]!.id);
    assert.equal(sim.state.pins[gatePin]?.dwellUnlocked, false);
    sim.advance(DWELL - 20);
    assert.deepEqual(typesOf(sim.tick()), ["DWELL_UNLOCKED"], "the original 60 s clock completes");
    assert.equal(ofType(sim.events, "DWELL_STARTED").length, 1);
  });

  it("keeps the mock-GPS flag when the gate state is handed over", () => {
    const { doctors, routePlan } = splitGateRoute();
    const sim = createTrackerSim(routePlan);
    const gatePin = dwellAtGate(sim, doctors[0]!.id);
    sim.ping(north(10), { mocked: true });
    sim.resolve(doctors[0]!.id, "ON_SITE");
    assert.equal(sim.state.pins[gatePin]?.mockedSeen, true);
    const item = submissionFor(sim, doctors[1]!.id, gatePin);
    assert.equal((item.payload as { gpsMocked?: boolean }).gpsMocked, true);
  });

  it("never carries a gate the MR walked away from (Red Alert / LEFT_WITHOUT_SUBMIT)", () => {
    const { doctors, routePlan } = splitGateRoute();
    const sim = createTrackerSim(routePlan);
    const gatePin = dwellAtGate(sim, doctors[0]!.id);
    sim.ping(north(400));
    sim.advance(LEAVE_SEC);
    sim.tick();
    assert.equal(sim.outcomeOf(doctors[0]!.id), "LEFT_WITHOUT_SUBMIT");
    assert.equal(sim.state.activeStopId, routePlan.stops[1]?.id);
    assert.equal(sim.state.stops[1]?.status, "PLANNED");
    assert.equal(sim.state.pins[gatePin]?.dwellUnlocked, false);
    assert.equal(sim.state.pins[gatePin]?.dwellStartedAt, null);
  });

  it("does not carry a gate whose doctors were finished before the MR walked to a linked chemist", () => {
    const meera = gateDoctor("Dr. Meera");
    const chemist = chemistAt(north(150));
    const arjun = gateDoctor("Dr. Arjun");
    const routePlan = plan([stop(1, [meera, chemist]), stop(2, [arjun])]);
    const sim = createTrackerSim(routePlan);
    dwellAtGate(sim, meera.id);
    sim.resolve(meera.id, "ON_SITE");
    sim.ping(north(145));
    sim.advance(DWELL);
    sim.tick();
    sim.resolve(chemist.id, "ON_SITE");
    assert.equal(sim.state.activeStopId, routePlan.stops[1]?.id);
    assert.equal(sim.state.stops[1]?.status, "PLANNED", "the gate stopped being watched once its doctors were done");
    assert.equal(sim.state.pins[sim.pinIdOf(arjun.id)]?.dwellUnlocked, false);
  });
});

describe("MAIN_GATE shared dwell: an ad-hoc doctor on the same gate", () => {
  it("an ad-hoc doctor added while standing at the gate is armed next, already unlocked", () => {
    const meera = gateDoctor("Dr. Meera");
    const elsewhere = doctorAt(north(5000), "FRONT_DOOR", "Dr. Elsewhere");
    const routePlan = plan([stop(1, [meera]), stop(2, [elsewhere])]);
    const sim = createTrackerSim(routePlan);
    const gatePin = dwellAtGate(sim, meera.id);

    const walkIn = adHocSubject(BASE, { name: "Dr. Walk-in", pinType: "MAIN_GATE" });
    const input = adHocInput(walkIn);
    sim.addAdHoc(input);
    assert.equal(sim.state.activeStopId, routePlan.stops[0]?.id, "the ARRIVED doorstep lock is never broken");
    assert.equal(sim.pinIdOf(input.targetId), gatePin);

    sim.resolve(meera.id, "ON_SITE");
    assert.equal(sim.state.activeStopId, input.stopId);
    assert.equal(sim.state.stops.find((s) => s.stopId === input.stopId)?.status, "ARRIVED");
    const item = submissionFor(sim, input.targetId, gatePin);
    assert.equal((item.payload as { route_stop_target_id: string }).route_stop_target_id, input.targetId);
    sim.resolve(input.targetId, "ON_SITE");
    assert.equal(ofType(sim.events, "DWELL_STARTED").length, 1);
    assert.equal(sim.state.activeStopId, routePlan.stops[1]?.id);
  });
});
