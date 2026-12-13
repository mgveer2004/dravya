import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adHocActionMode, adHocAddedCopy, adHocErrorFeedback, buildAdHocCandidates } from "../src/features/tracker/ad-hoc-picker";
import { TrackerInputError } from "../src/features/tracker/engine";
import { AREA_1, chemist, doctor } from "./support/directory-fixtures";
import { plan, stop } from "./support/home-fixtures";
import { BASE, createTrackerSim, doctorAt, north } from "./support/tracker-fixtures";

const OTHER_AREA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const at = (meters: number) => ({ latitude: north(meters).lat, longitude: north(meters).lng });

describe("+ Add Stop candidates", () => {
  const near = doctor({ name: "Dr. Near", facilityName: "Near Clinic", ...at(200) });
  const far = doctor({ name: "Dr. Far", facilityName: "Far Clinic", ...at(4000) });
  const pending = doctor({ name: "Dr. Pending", status: "PENDING_APPROVAL", ...at(100) });
  const unsynced = doctor({ name: "Dr. Unsynced", localSync: { state: "PENDING_SYNC", reason: null }, ...at(100) });
  const elsewhere = doctor({ name: "Dr. Elsewhere", areaId: OTHER_AREA, ...at(100) });
  const shop = chemist({ name: "Sri Sai Medicals", ...at(1000) });
  const query = { doctors: [far, near, pending, unsynced, elsewhere], chemists: [shop], areaIds: [AREA_1], query: "", filter: "ALL" as const, from: BASE };

  it("lists only synced ACTIVE doctors and chemists of the MR's Areas, nearest first", () => {
    const rows = buildAdHocCandidates(query);
    assert.deepEqual(
      rows.map((row) => [row.name, row.isChemist, row.distanceLabel]),
      [
        ["Dr. Near", false, "200 m away"],
        ["Sri Sai Medicals", true, "1.0 km away"],
        ["Dr. Far", false, "4.0 km away"],
      ],
    );
    assert.equal(rows[0]?.detail, "Cardiologist · Near Clinic · Dev 4th Block");
    assert.deepEqual(rows[0]?.subject, {
      entityId: near.id,
      entityType: "DOCTOR",
      name: "Dr. Near",
      facilityName: "Near Clinic",
      lat: near.latitude,
      lng: near.longitude,
      pinType: "FRONT_DOOR",
      status: "ACTIVE",
      areaId: AREA_1,
    });
  });

  it("filters by type and searches name, clinic and Micro-Area; alphabetical without a fix", () => {
    assert.deepEqual(buildAdHocCandidates({ ...query, filter: "CHEMISTS" }).map((row) => row.name), ["Sri Sai Medicals"]);
    assert.deepEqual(buildAdHocCandidates({ ...query, filter: "DOCTORS", query: "far clinic" }).map((row) => row.name), ["Dr. Far"]);
    assert.deepEqual(buildAdHocCandidates({ ...query, query: "4th block", from: null }).map((row) => row.name), ["Dr. Far", "Dr. Near", "Sri Sai Medicals"]);
    assert.deepEqual(buildAdHocCandidates({ ...query, areaIds: [] }), []);
  });
});

describe("+ Add Stop actions and outcomes", () => {
  const routePlan = () => plan([stop(1, [doctorAt(BASE, "FRONT_DOOR", "Dr. One")]), stop(2, [doctorAt(north(5000), "FRONT_DOOR", "Dr. Two")])]);

  it("Add & Go while en route or with nothing armed; Add to Queue while ARRIVED with open visits", () => {
    const sim = createTrackerSim(routePlan());
    assert.deepEqual(adHocActionMode(sim.state), { label: "Add & Go", activateNow: true, variant: "field" });
    sim.ping(north(10));
    assert.deepEqual(adHocActionMode(sim.state), { label: "Add to Queue", activateNow: false, variant: "tint" });
    sim.divert("Clinic Closed");
    sim.divert("Clinic Closed");
    assert.equal(sim.state.activeStopId, null);
    assert.equal(adHocActionMode(sim.state).label, "Add & Go");
  });

  it("toasts heading-to when armed, and the queued copy when it only joined the route", () => {
    assert.equal(adHocAddedCopy("Dr. Rao", true), "Added & heading to Dr. Rao");
    assert.equal(adHocAddedCopy("Dr. Rao", false), "Dr. Rao added to today's route — finish or divert your current stop to start");
  });

  it("offers Revisit Now for a stop skipped earlier unless ARRIVED elsewhere; other refusals stay inline", () => {
    const sim = createTrackerSim(routePlan());
    const skipped = new TrackerInputError("ALREADY_ON_ROUTE_DIVERTED", "You diverted this stop earlier today. Tap GO to revisit it.", "stop-9");
    assert.deepEqual(adHocErrorFeedback(skipped, "Dr. Rao", sim.state), { kind: "SKIPPED_EARLIER", stopId: "stop-9", message: "Dr. Rao was skipped earlier today", canRevisit: true });
    sim.ping(north(10));
    assert.deepEqual(adHocErrorFeedback(skipped, "Dr. Rao", sim.state), {
      kind: "SKIPPED_EARLIER",
      stopId: "stop-9",
      message: "Dr. Rao was skipped earlier today",
      canRevisit: false,
    });

    const onRoute = new TrackerInputError("ALREADY_ON_ROUTE", "This doctor or chemist is already on today's route.", "stop-1");
    assert.deepEqual(adHocErrorFeedback(onRoute, "Dr. Rao", sim.state), { kind: "BLOCKED", message: "This doctor or chemist is already on today's route." });
    assert.deepEqual(adHocErrorFeedback(new Error("disk full"), "Dr. Rao", sim.state), { kind: "BLOCKED", message: "Couldn't add this stop. Try again." });
  });
});
