import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeMenuPosition, MENU_EDGE_MARGIN, MENU_GAP } from "../src/components/anchored-menu-position";
import { areaOptionLabel, areaPillLabel, isMultiArea, resolveActiveAreaId, scopeToArea } from "../src/features/directory/area-switcher";
import { buildDirectoryEntries } from "../src/features/directory/entries";
import { chemist, doctor } from "./support/directory-fixtures";

const JAY = { id: "a1", code: "BLR-JAY-01", name: "Jayanagar" };
const KOR = { id: "a2", code: "BLR-KOR-01", name: "Koramangala" };
const IND = { id: "a3", code: "BLR-IND-01", name: "Indiranagar" };

describe("Area pill", () => {
  it("shows just the code for a single Area and no dropdown", () => {
    assert.equal(areaPillLabel([JAY], JAY.id), "BLR-JAY-01");
    assert.equal(isMultiArea([JAY]), false);
  });

  it("shows the active code plus the other Areas for 2+ Areas", () => {
    assert.equal(areaPillLabel([JAY, KOR], JAY.id), "BLR-JAY-01 + 1");
    assert.equal(areaPillLabel([JAY, KOR, IND], KOR.id), "BLR-KOR-01 + 2");
    assert.equal(isMultiArea([JAY, KOR]), true);
  });

  it("renders nothing when no Area is assigned and labels dropdown rows as `Name · CODE`", () => {
    assert.equal(areaPillLabel([], null), null);
    assert.equal(areaOptionLabel(JAY), "Jayanagar · BLR-JAY-01");
  });
});

describe("active Area", () => {
  it("keeps a still-assigned choice, otherwise falls back to the first Area", () => {
    assert.equal(resolveActiveAreaId([JAY, KOR], KOR.id), KOR.id);
    assert.equal(resolveActiveAreaId([JAY, KOR], "gone"), JAY.id);
    assert.equal(resolveActiveAreaId([JAY, KOR], null), JAY.id);
    assert.equal(resolveActiveAreaId([], null), null);
  });

  it("scopes Directory rows strictly to the selected Area with zero mixing", () => {
    const inJay = doctor({ name: "Dr. Jay", areaId: JAY.id });
    const inKor = doctor({ name: "Dr. Kor", areaId: KOR.id });
    const jayChem = chemist({ name: "Jay Rx", areaId: JAY.id });
    const korChem = chemist({ name: "Kor Rx", areaId: KOR.id });
    const areas = [JAY, KOR];

    const jayEntries = buildDirectoryEntries(scopeToArea([inJay, inKor], areas, JAY.id), scopeToArea([jayChem, korChem], areas, JAY.id));
    assert.deepEqual(jayEntries.map((e) => (e.type === "independent_chemist" ? e.chemist.name : e.doctor.name)).sort(), ["Dr. Jay", "Jay Rx"]);

    const korEntries = buildDirectoryEntries(scopeToArea([inJay, inKor], areas, KOR.id), scopeToArea([jayChem, korChem], areas, KOR.id));
    assert.deepEqual(korEntries.map((e) => (e.type === "independent_chemist" ? e.chemist.name : e.doctor.name)).sort(), ["Dr. Kor", "Kor Rx"]);
  });

  it("does not filter at all for a single Area", () => {
    const rows = [doctor({ areaId: JAY.id }), doctor({ areaId: null })];
    assert.equal(scopeToArea(rows, [JAY], JAY.id).length, 2);
  });
});

describe("anchored popover position", () => {
  it("opens directly below the trigger, left aligned", () => {
    const pos = computeMenuPosition({ x: 20, y: 100, width: 120, height: 36 }, 200, 360, "left");
    assert.deepEqual(pos, { top: 100 + 36 + MENU_GAP, left: 20, width: 200 });
  });

  it("right-aligns to the trigger and clamps inside the screen", () => {
    const right = computeMenuPosition({ x: 250, y: 50, width: 90, height: 38 }, 188, 360, "right");
    assert.equal(right.left + right.width, 340);
    const clamped = computeMenuPosition({ x: 300, y: 50, width: 40, height: 38 }, 220, 360, "left");
    assert.equal(clamped.left, 360 - 220 - MENU_EDGE_MARGIN);
    const tiny = computeMenuPosition({ x: 0, y: 0, width: 10, height: 10 }, 400, 300, "left");
    assert.equal(tiny.width, 300 - MENU_EDGE_MARGIN * 2);
  });
});
