import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canReadStockHistory, chemistsLinkedTo, doctorsLinkedTo, formatStockDate, isDispensing, toStockRows, visitStage } from "../src/features/directory/profile";
import {
  areasFromTerritories,
  areasInCity,
  autoSelectArea,
  autoSelectSingles,
  buildTerritoryTree,
  citiesInState,
  EMPTY_SELECTION,
  isTerritoryComplete,
  microAreasInArea,
  selectArea,
  selectTerritory,
  stateCityLabel,
} from "../src/features/directory/territory-picker";
import { chemist, doctor } from "./support/directory-fixtures";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const states = [
  { id: id(1), name: "Karnataka" },
  { id: id(2), name: "Kerala" },
] as never;
const cities = [
  { id: id(11), name: "Bengaluru", state_id: id(1) },
  { id: id(12), name: "Mysuru", state_id: id(1) },
  { id: id(13), name: "Kochi", state_id: id(2) },
] as never;
const areas = [
  { id: id(21), code: "BLR-01", name: "Devanahalli", cityId: id(11), microAreas: [{ id: id(31), name: "Dev 4th Block" }, { id: id(32), name: "Dev 5th Block" }] },
  { id: id(22), code: "BLR-02", name: "Yelahanka", cityId: id(11), microAreas: [{ id: id(33), name: "Yel Main" }] },
];

describe("territory cascade State -> City -> Area -> Micro-Area", () => {
  const tree = buildTerritoryTree(states, cities, areas);

  it("offers only states, cities and areas that sit above the MR's own Areas", () => {
    assert.deepEqual(tree.states.map((s) => s.name), ["Karnataka"]);
    assert.deepEqual(tree.cities.map((c) => c.name), ["Bengaluru"]);
    assert.deepEqual(areasInCity(tree, id(11)).map((a) => a.code), ["BLR-01", "BLR-02"]);
    assert.deepEqual(citiesInState(tree, id(2)), []);
    assert.deepEqual(microAreasInArea(tree, id(21)).map((m) => m.name), ["Dev 4th Block", "Dev 5th Block"]);
  });

  it("auto-selects single-option levels and stops where a real choice exists", () => {
    const next = autoSelectSingles(tree, EMPTY_SELECTION);
    assert.deepEqual(next, { stateId: id(1), cityId: id(11), areaId: null, microAreaId: null });
  });

  it("clears everything below a changed level", () => {
    const full = selectTerritory(tree, EMPTY_SELECTION, "microAreaId", id(31));
    const changed = selectTerritory(tree, { stateId: id(1), cityId: id(11), areaId: id(21), microAreaId: id(31) }, "areaId", id(22));
    assert.equal(isTerritoryComplete(full), true);
    assert.equal(changed.areaId, id(22));
    assert.equal(changed.microAreaId, id(33), "single micro-area of the new Area is auto-selected");
    assert.equal(isTerritoryComplete(EMPTY_SELECTION), false);
  });

  it("builds Areas from the MR territories only", () => {
    assert.deepEqual(areasFromTerritories(null), []);
    assert.deepEqual(areasFromTerritories({ role: "ASM", zones: [] } as never), []);
  });
});

describe("area-first territory picker (State & City derived, read-only)", () => {
  const tree = buildTerritoryTree(states, cities, areas);
  const single = buildTerritoryTree(states, cities, [areas[1]] as never);

  it("locks the only Area and fills State, City and its single Micro-Area", () => {
    const next = autoSelectArea(single, EMPTY_SELECTION);
    assert.deepEqual(next, { stateId: id(1), cityId: id(11), areaId: id(22), microAreaId: id(33) });
    assert.equal(stateCityLabel(single, next), "Karnataka · Bengaluru");
  });

  it("waits for a pick when the MR has 2+ Areas, then derives State and City from it", () => {
    assert.deepEqual(autoSelectArea(tree, EMPTY_SELECTION), EMPTY_SELECTION);
    assert.equal(stateCityLabel(tree, EMPTY_SELECTION), null);
    const picked = selectArea(tree, EMPTY_SELECTION, id(21));
    assert.deepEqual(picked, { stateId: id(1), cityId: id(11), areaId: id(21), microAreaId: null });
  });

  it("clears the Micro-Area when switching Area and ignores unknown Areas", () => {
    const full = { stateId: id(1), cityId: id(11), areaId: id(21), microAreaId: id(31) };
    assert.equal(selectArea(tree, full, id(22)).microAreaId, id(33));
    assert.equal(selectArea(tree, full, id(21)), full);
    assert.equal(selectArea(tree, full, id(99)), full);
    assert.deepEqual(autoSelectArea(tree, { ...full, areaId: id(99) }), EMPTY_SELECTION);
    assert.equal(autoSelectArea(tree, { ...full, microAreaId: id(33) }).microAreaId, null, "a Micro-Area outside the Area is dropped");
  });
});

describe("entity profile helpers", () => {
  it("shows `Visit X of 9` from the server-owned visit count, capped at 9", () => {
    assert.equal(visitStage(0).label, "Visit 1 of 9");
    assert.equal(visitStage(3).label, "Visit 4 of 9");
    assert.equal(visitStage(8).label, "Visit 9 of 9");
    assert.equal(visitStage(8).isFinalStage, true);
    assert.equal(visitStage(40).label, "Visit 9 of 9");
    assert.equal(visitStage(-2).label, "Visit 1 of 9");
  });

  it("lists tiered partners both ways (a chemist may serve many doctors) and flags dispensing doctors", () => {
    const dr = doctor();
    const second = doctor();
    const solo = doctor();
    const flagged = doctor({ isDispensing: true });
    const rx = chemist({
      linkedDoctors: [
        { linkId: id(41), partnerId: dr.id, partnerName: dr.name, partnerCode: null, tier: "PRIMARY", distanceMeters: 30, status: "ACTIVE" },
        { linkId: id(42), partnerId: second.id, partnerName: second.name, partnerCode: null, tier: "TERRITORY", distanceMeters: 150, status: "ACTIVE" },
      ],
    });
    const legacy = chemist({ linkedDoctorId: dr.id, linkedDoctorName: dr.name });
    const drWithLinks = { ...dr, linkedChemists: [{ linkId: id(41), partnerId: rx.id, partnerName: rx.name, partnerCode: null, tier: "PRIMARY" as const, distanceMeters: 30, status: "ACTIVE" as const }] };

    assert.deepEqual(chemistsLinkedTo(drWithLinks, [rx, legacy]).map(({ link, partner }) => [link.tier, partner?.id]), [
      ["PRIMARY", rx.id],
      ["PRIMARY", legacy.id],
    ]);
    assert.deepEqual(doctorsLinkedTo(rx, [dr, second, solo]).map(({ partner }) => partner?.id), [dr.id, second.id]);
    assert.deepEqual(doctorsLinkedTo(legacy, []).map(({ link }) => link.partnerName), [dr.name]);
    assert.deepEqual(doctorsLinkedTo(chemist(), [dr]), []);
    assert.equal(isDispensing(solo, [rx, legacy]), true);
    assert.equal(isDispensing(flagged, [rx]), true);
    assert.equal(isDispensing(dr, [legacy]), false);
  });

  it("formats stock history rows in IST", () => {
    assert.equal(formatStockDate("2026-11-12T20:00:00.000Z"), "13 Nov 2026");
    assert.equal(formatStockDate("not a date"), "not a date");
    const [row] = toStockRows([{ id: id(9), product_name: "Dravya Syrup", packaging: "100ml", quantity: 12, occurred_at: "2026-11-12T05:00:00.000Z" } as never]);
    assert.deepEqual(row, { id: id(9), product: "Dravya Syrup", packaging: "100ml", quantity: 12, date: "12 Nov 2026" });
  });
});

describe("stock history access", () => {
  it("mirrors the API allow-list: MRs never request it (the API answers 403)", () => {
    assert.equal(canReadStockHistory("MR"), false);
    assert.equal(canReadStockHistory(null), false);
    for (const role of ["ASM", "RBM", "SENIOR_MANAGER", "CEO"] as const) assert.equal(canReadStockHistory(role), true, role);
  });
});
