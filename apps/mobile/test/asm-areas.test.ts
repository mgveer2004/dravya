import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MyTerritoriesResponse } from "../src/api/read-models";
import { areaLabel, asmZoneSummary, formatZoneCode, mrAreasFromTerritory } from "../src/features/asm/asm-areas";
import { USER_ID, uuid } from "./support/home-fixtures";

type AsmTerritory = Extract<MyTerritoriesResponse, { role: "ASM" }>;
type Zone = AsmTerritory["zones"][number];
type Area = Zone["areas"][number];

const BLR = { id: uuid(), code: "BLR", name: "Bengaluru" };

const area = (name: string, code: string, mrName: string | null = "Asha Rao"): Area => ({
  id: uuid(),
  code,
  name,
  micro_areas: [],
  mr: mrName === null ? null : { id: USER_ID, full_name: mrName, employee_code: null },
  needs_mr: mrName === null,
});

const zone = (name: string, areas: Area[], region: Zone["region"] = BLR): Zone => ({ id: uuid(), name, region, areas });
const asm = (...zones: Zone[]): AsmTerritory => ({ role: "ASM", zones });
const areasOf = (count: number): Area[] => Array.from({ length: count }, (_, i) => area(`Area ${i + 1}`, `BLR-A-${String(i + 1).padStart(2, "0")}`));

describe("formatZoneCode", () => {
  it("prefixes the region code and hyphenates the zone name", () => {
    assert.equal(formatZoneCode({ name: "ZONE 1", region: { code: "BLR" } }), "BLR-ZONE-1");
    assert.equal(formatZoneCode({ name: "Zone 01", region: { code: "blr" } }), "BLR-ZONE-01");
    assert.equal(formatZoneCode({ name: "  South   East  ", region: { code: "BLR" } }), "BLR-SOUTH-EAST");
    assert.equal(formatZoneCode({ name: "Zone - 2", region: { code: "BLR" } }), "BLR-ZONE-2");
  });

  it("never double-prefixes a name that already carries the region code (hyphen or space, any case)", () => {
    assert.equal(formatZoneCode({ name: "BLR-ZONE-1", region: { code: "BLR" } }), "BLR-ZONE-1");
    assert.equal(formatZoneCode({ name: "blr zone 1", region: { code: "BLR" } }), "BLR-ZONE-1");
    assert.equal(formatZoneCode({ name: "BLR", region: { code: "BLR" } }), "BLR");
    assert.equal(formatZoneCode({ name: "BLRX 1", region: { code: "BLR" } }), "BLR-BLRX-1", "a longer word is not the prefix");
  });

  it("falls back to the normalized name without a region code", () => {
    assert.equal(formatZoneCode({ name: "Zone 1", region: { code: null } }), "ZONE-1");
    assert.equal(formatZoneCode({ name: "Zone 1", region: { code: "  " } }), "ZONE-1");
    assert.equal(formatZoneCode({ name: "Zone 1", region: null }), "ZONE-1");
    assert.equal(formatZoneCode({ name: " ", region: { code: "BLR" } }), "BLR");
  });
});

describe("asmZoneSummary", () => {
  it("is null until the ASM territory payload is known (never a false 'No zone assigned')", () => {
    assert.equal(asmZoneSummary(null), null);
    assert.equal(asmZoneSummary({ role: "MR", areas: [] }), null);
  });

  it("singular, plural, zero and 15+ area pills", () => {
    assert.equal(asmZoneSummary(asm(zone("ZONE 1", areasOf(1))))?.pillLabel, "BLR-ZONE-1 · 1 area");
    assert.equal(asmZoneSummary(asm(zone("ZONE 1", areasOf(3))))?.pillLabel, "BLR-ZONE-1 · 3 areas");
    assert.equal(asmZoneSummary(asm(zone("ZONE 1", [])))?.pillLabel, "BLR-ZONE-1 · 0 areas");
    const big = asmZoneSummary(asm(zone("ZONE 1", areasOf(15))));
    assert.equal(big?.pillLabel, "BLR-ZONE-1 · 15 areas");
    assert.equal(big?.totalAreas, 15);
    assert.equal(big?.groups[0]?.areas.length, 15);
  });

  it("an empty territory falls back cleanly", () => {
    assert.deepEqual(asmZoneSummary(asm()), {
      primaryZoneLabel: "No Zone Assigned",
      territoryDisplay: "Not assigned yet",
      totalAreas: 0,
      pillLabel: "No zone assigned",
      groups: [],
    });
  });

  it("multiple zones: compact pill, every zone on Profile, one group per zone in server order", () => {
    const summary = asmZoneSummary(asm(zone("ZONE 1", areasOf(5)), zone("BLR ZONE 2", areasOf(3)), zone("North", [], { id: uuid(), code: null, name: null })));
    assert.equal(summary?.primaryZoneLabel, "BLR-ZONE-1");
    assert.equal(summary?.pillLabel, "BLR-ZONE-1 +2 · 8 areas");
    assert.equal(summary?.territoryDisplay, "BLR-ZONE-1, BLR-ZONE-2, NORTH");
    assert.deepEqual(
      summary?.groups.map((g) => [g.zoneLabel, g.regionName, g.areas.length]),
      [
        ["BLR-ZONE-1", "Bengaluru", 5],
        ["BLR-ZONE-2", "Bengaluru", 3],
        ["NORTH", null, 0],
      ],
    );
  });

  it("Profile territory for a single zone is just its code", () => {
    assert.equal(asmZoneSummary(asm(zone("Zone 1", areasOf(3))))?.territoryDisplay, "BLR-ZONE-1");
  });

  it("rows: readable names sorted naturally, code only when distinct, MR name or Vacant", () => {
    const summary = asmZoneSummary(
      asm(
        zone("ZONE 1", [
          area("Dev Jayanagar", "DEV-TST-01", "Asha Rao"),
          area(" ", "KOR-03", null),
          area("Area 10", "A10", "  "),
          area("Area 2", "A2", "Bharat Shah"),
        ]),
      ),
    );
    assert.deepEqual(
      summary?.groups[0]?.areas.map(({ name, code, mrName, needsMr }) => ({ name, code, mrName, needsMr })),
      [
        { name: "Area 2", code: "A2", mrName: "Bharat Shah", needsMr: false },
        { name: "Area 10", code: "A10", mrName: null, needsMr: true },
        { name: "Dev Jayanagar", code: "DEV-TST-01", mrName: "Asha Rao", needsMr: false },
        { name: "KOR-03", code: null, mrName: null, needsMr: true },
      ],
    );
  });
});

describe("ASM Area labels", () => {
  it("shows readable names, never raw codes when a name exists", () => {
    const territory = asm(zone("Dev South", [area("Dev Jayanagar", "DEV-TST-01"), area("Dev Basavanagudi", "DEV-TST-02"), area(" ", "DEV-TST-03", null)]));
    assert.equal(areaLabel({ code: "DEV-TST-03", name: " " }), "DEV-TST-03");
    assert.deepEqual(mrAreasFromTerritory(territory), { [USER_ID]: ["Dev Jayanagar", "Dev Basavanagudi"] });
  });
});
