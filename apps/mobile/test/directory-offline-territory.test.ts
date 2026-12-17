import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MyTerritoriesResponse } from "../src/api/read-models";
import { buildEntityPreview } from "../src/features/directory/add-entity";
import {
  autoSelectArea,
  buildOfflineTerritoryTree,
  EMPTY_SELECTION,
  isTerritoryComplete,
  microAreasInArea,
  selectArea,
  stateCityLabel,
} from "../src/features/directory/territory-picker";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** The encrypted TERRITORY snapshot (GET /api/my-territories) already on the phone from the last online session. */
const cached: MyTerritoriesResponse = {
  role: "MR",
  areas: [
    {
      id: id(21),
      code: "DEV-TST-01",
      name: "Devanahalli",
      region: { id: id(11), code: "BLR", name: "Bengaluru" },
      assigned_at: "2026-11-01T00:00:00.000Z",
      micro_areas: [
        { id: id(32), name: "Dev 5th Block" },
        { id: id(31), name: "Dev 4th Block" },
      ],
    },
    {
      id: id(22),
      code: "DEV-TST-02",
      name: "Yelahanka",
      region: { id: id(11), code: "BLR", name: "Bengaluru" },
      assigned_at: "2026-11-01T00:00:00.000Z",
      micro_areas: [{ id: id(33), name: "Yel Main" }],
    },
  ],
};

describe("Add Doctor / Add Chemist offline territory fallback", () => {
  it("rebuilds the picker from the cached snapshot when the geography endpoints are unreachable", () => {
    const tree = buildOfflineTerritoryTree(cached);
    assert.ok(tree, "a cached territory always yields a usable tree");
    assert.deepEqual(tree.areas.map((area) => area.code), ["DEV-TST-01", "DEV-TST-02"]);
    assert.deepEqual(tree.cities, [{ id: id(11), name: "Bengaluru", state_id: null }], "one City per distinct region");
    assert.deepEqual(tree.states, []);
    assert.deepEqual(microAreasInArea(tree, id(21)).map((micro) => micro.name), ["Dev 4th Block", "Dev 5th Block"]);
  });

  it("lets the MR pick an Area and Micro-Area and builds the local preview row", () => {
    const tree = buildOfflineTerritoryTree(cached)!;
    const picked = { ...selectArea(tree, EMPTY_SELECTION, id(22)) };
    assert.equal(picked.cityId, id(11));
    assert.equal(picked.stateId, null, "State is unknown offline and is not required to submit");
    assert.equal(picked.microAreaId, id(33), "a single Micro-Area is picked automatically");
    assert.equal(isTerritoryComplete(picked), true);
    assert.equal(stateCityLabel(tree, picked), "Bengaluru");
    assert.deepEqual(
      { ...buildEntityPreview(tree, picked, { latitude: 13.1, longitude: 77.6 }) },
      { micro_area_name: "Yel Main", area_id: id(22), area_code: "DEV-TST-02", area_name: "Yelahanka", latitude: 13.1, longitude: 77.6 },
    );
  });

  it("keeps a restored draft selection valid offline", () => {
    const tree = buildOfflineTerritoryTree(cached)!;
    const restored = autoSelectArea(tree, { stateId: id(1), cityId: id(11), areaId: id(21), microAreaId: id(31) });
    assert.equal(restored.microAreaId, id(31));
    assert.equal(restored.stateId, id(1), "a State remembered from an online draft is kept");
  });

  it("has nothing to offer without a cached MR territory", () => {
    assert.equal(buildOfflineTerritoryTree(null), null);
    assert.equal(buildOfflineTerritoryTree({ role: "MR", areas: [] }), null);
    assert.equal(buildOfflineTerritoryTree({ role: "ASM", zones: [] }), null);
  });

  it("a region without a name still lets the MR choose, just without a summary line", () => {
    const tree = buildOfflineTerritoryTree({ role: "MR", areas: [{ ...cached.areas[0]!, region: { id: id(11), code: null, name: null } }] })!;
    const picked = autoSelectArea(tree, EMPTY_SELECTION);
    assert.equal(picked.areaId, id(21));
    assert.equal(stateCityLabel(tree, picked), null);
  });
});
