import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  chemistLinkOptions,
  doctorLinkOptions,
  OUT_OF_RANGE_LABEL,
  pruneSelections,
  setChemistLinkTier,
  setDoctorLinkTier,
  tierChoices,
  toggleChemistLink,
  toggleDoctorLink,
  toLinkedChemistInputs,
  toLinkedDoctorInputs,
  validateChemistSelections,
  type LinkSelection,
} from "../src/features/directory/tiered-links";
import type { TieredLink } from "../src/features/directory/models";
import { chemist, doctor, MICRO_AREA_A, MICRO_AREA_B } from "./support/directory-fixtures";

const at = (meters: number) => ({ latitude: 12.97 + meters / 111_195, longitude: 77.59 });
const pin = at(0);

const activePrimary = (partnerId: string): TieredLink => ({
  linkId: "0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e",
  partnerId,
  partnerName: "Existing Rx",
  partnerCode: null,
  tier: "PRIMARY",
  distanceMeters: 40,
  status: "ACTIVE",
});

describe("Add Doctor Section 5: chemist picker (<= 200 m for every tier)", () => {
  const near = chemist({ name: "Near Rx", ...at(35) });
  const edge = chemist({ name: "Edge Rx", ...at(199.4) });
  const far = chemist({ name: "Far Rx", ...at(260) });
  const pending = chemist({ name: "Pending Rx", status: "PENDING_APPROVAL", ...at(10) });
  const otherMicro = chemist({ name: "Other Rx", microAreaId: MICRO_AREA_B, ...at(10) });
  const pool = [far, edge, near, pending, otherMicro];

  it("lists ACTIVE chemists of the Micro-Area with distances; > 200 m is shown but blocked", () => {
    const options = chemistLinkOptions(pool, { microAreaId: MICRO_AREA_A, pin, query: "", selected: [] });
    assert.deepEqual(
      options.map((o) => [o.name, o.distanceMeters, o.selectable, o.blockedReason]),
      [
        ["Near Rx", 35, true, null],
        ["Edge Rx", 199, true, null],
        ["Far Rx", 260, false, OUT_OF_RANGE_LABEL],
      ],
    );
    assert.equal(OUT_OF_RANGE_LABEL, "> 200m (Out of range)");
  });

  it("needs a pin before anything can be picked, and a Micro-Area before anything is listed", () => {
    const noPin = chemistLinkOptions(pool, { microAreaId: MICRO_AREA_A, pin: null, query: "", selected: [] });
    assert.ok(noPin.every((o) => !o.selectable && o.distanceMeters === null && o.blockedReason === "Lock the GPS pin first"));
    assert.deepEqual(chemistLinkOptions(pool, { microAreaId: null, pin, query: "", selected: [] }), []);
  });

  it("search narrows the list but keeps already-selected chemists visible", () => {
    const selected: LinkSelection[] = [{ partnerId: edge.id, tier: "PRIMARY" }];
    const options = chemistLinkOptions(pool, { microAreaId: MICRO_AREA_A, pin, query: "near", selected });
    assert.deepEqual(options.map((o) => o.name).sort(), ["Edge Rx", "Near Rx"]);
    assert.equal(options.find((o) => o.id === edge.id)?.selection?.tier, "PRIMARY");
  });

  it("first pick defaults to Primary, later ones to Secondary; out-of-range picks are ignored; tapping again removes", () => {
    const options = chemistLinkOptions(pool, { microAreaId: MICRO_AREA_A, pin, query: "", selected: [] });
    const [nearOpt, edgeOpt, farOpt] = options;
    let selected = toggleChemistLink([], nearOpt!);
    selected = toggleChemistLink(selected, edgeOpt!);
    selected = toggleChemistLink(selected, farOpt!);
    assert.deepEqual(selected, [
      { partnerId: near.id, tier: "PRIMARY" },
      { partnerId: edge.id, tier: "SECONDARY" },
    ]);
    assert.deepEqual(toggleChemistLink(selected, nearOpt!), [{ partnerId: edge.id, tier: "SECONDARY" }]);
  });

  it("keeps at most one Primary: promoting another demotes the old one", () => {
    const selected: LinkSelection[] = [
      { partnerId: near.id, tier: "PRIMARY" },
      { partnerId: edge.id, tier: "TERRITORY" },
    ];
    const promoted = setChemistLinkTier(selected, edge.id, "PRIMARY");
    assert.deepEqual(promoted, [
      { partnerId: near.id, tier: "SECONDARY" },
      { partnerId: edge.id, tier: "PRIMARY" },
    ]);
    assert.equal(validateChemistSelections(promoted), null);
    assert.match(validateChemistSelections([...promoted, { partnerId: far.id, tier: "PRIMARY" }]) ?? "", /only one Primary/);
    assert.deepEqual(toLinkedChemistInputs(promoted), [
      { chemist_id: near.id, link_tier: "SECONDARY" },
      { chemist_id: edge.id, link_tier: "PRIMARY" },
    ]);
  });

  it("prunes selections that fell out of range after the pin moved", () => {
    const selected: LinkSelection[] = [
      { partnerId: near.id, tier: "PRIMARY" },
      { partnerId: edge.id, tier: "SECONDARY" },
    ];
    const movedPin = at(-50); // edge is now ~249 m away
    const options = chemistLinkOptions(pool, { microAreaId: MICRO_AREA_A, pin: movedPin, query: "", selected });
    assert.deepEqual(pruneSelections(selected, options), [{ partnerId: near.id, tier: "PRIMARY" }]);
  });
});

describe("Add Chemist Section 5: doctor picker", () => {
  const free = doctor({ name: "Dr. Free", ...at(20) });
  const hasPrimary = doctor({ name: "Dr. Taken", ...at(30), linkedChemists: [activePrimary("ffffffff-ffff-4fff-8fff-ffffffffffff")] });
  const gate = doctor({ name: "Dr. Gate", facilityType: "MAIN_GATE", ...at(150) });
  const dispensing = doctor({ name: "Dr. Dispensing", isDispensing: true, ...at(5) });
  const far = doctor({ name: "Dr. Far", ...at(205) });
  const pool = [free, hasPrimary, gate, dispensing, far];

  it("lists non-dispensing Front Door and Main Gate doctors with distance; > 200 m blocked", () => {
    const options = doctorLinkOptions(pool, { microAreaId: MICRO_AREA_A, pin, query: "", selected: [] });
    assert.deepEqual(
      options.map((o) => [o.name, o.selectable, o.primaryAllowed]),
      [
        ["Dr. Free", true, true],
        ["Dr. Taken", true, false],
        ["Dr. Gate", true, true],
        ["Dr. Far", false, true],
      ],
    );
  });

  it("defaults to Secondary for a doctor that already has an ACTIVE Primary chemist, and refuses promoting it", () => {
    const options = doctorLinkOptions(pool, { microAreaId: MICRO_AREA_A, pin, query: "", selected: [] });
    const takenOpt = options.find((o) => o.id === hasPrimary.id)!;
    const freeOpt = options.find((o) => o.id === free.id)!;
    let selected = toggleDoctorLink([], freeOpt);
    selected = toggleDoctorLink(selected, takenOpt);
    assert.deepEqual(selected, [
      { partnerId: free.id, tier: "PRIMARY" },
      { partnerId: hasPrimary.id, tier: "SECONDARY" },
    ]);
    const refused = setDoctorLinkTier(selected, takenOpt, "PRIMARY");
    assert.equal(refused.error, "This doctor already has a Primary chemist.");
    assert.deepEqual(refused.selected, selected);
    const territory = setDoctorLinkTier(selected, takenOpt, "TERRITORY");
    assert.equal(territory.error, null);
    assert.deepEqual(toLinkedDoctorInputs(territory.selected), [
      { doctor_id: free.id, link_tier: "PRIMARY" },
      { doctor_id: hasPrimary.id, link_tier: "TERRITORY" },
    ]);
  });

  it("offers the three tier pills, greying Primary out when not allowed", () => {
    assert.deepEqual(tierChoices(true), [
      { tier: "PRIMARY", enabled: true },
      { tier: "SECONDARY", enabled: true },
      { tier: "TERRITORY", enabled: true },
    ]);
    assert.equal(tierChoices(false)[0]?.enabled, false);
  });
});
