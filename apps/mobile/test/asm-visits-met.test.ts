import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AsmHomeSource, MyTerritoriesResponse } from "../src/api/read-models";
import { buildVisitsMetViewModel, filterVisitsMetRows, formatDoctorChemistSplit } from "../src/features/asm/asm-visits-met";
import { asmSource, uuid } from "./support/home-fixtures";

type MrRow = AsmHomeSource["team_today"]["mrs"][number];

/** The fixture team (Asha 10/10 route ended, Bharat 2/20 on route, Chitra 0/0 no route) with the doctor / chemist split. */
function splitSource(): AsmHomeSource {
  const base = asmSource();
  const [a, b, c] = base.team_today.mrs as [MrRow, MrRow, MrRow];
  return {
    ...base,
    team_today: {
      ...base.team_today,
      doctors_met: 8,
      chemists_met: 4,
      mrs: [
        { ...a, doctors_met: 6, chemists_met: 4 },
        { ...b, doctors_met: 2, chemists_met: 0 },
        { ...c, doctors_met: 0, chemists_met: 0 },
      ],
    },
  };
}

const mr = (overrides: Partial<MrRow> & { full_name: string }): MrRow => ({
  mr_id: uuid(),
  employee_code: null,
  assigned_area_count: 1,
  planned: 0,
  completed: 0,
  did_not_meet: 0,
  mr_diverted: 0,
  ...overrides,
});

const territoryFor = (assignments: { mrId: string; name: string; areas: string[] }[]): MyTerritoriesResponse => ({
  role: "ASM",
  zones: [
    {
      id: uuid(),
      name: "Zone 1",
      region: { id: uuid(), code: "BLR", name: "Bengaluru" },
      areas: assignments.flatMap(({ mrId, name, areas }) =>
        areas.map((area) => ({ id: uuid(), code: area.toUpperCase(), name: area, micro_areas: [], mr: { id: mrId, full_name: name, employee_code: null }, needs_mr: false })),
      ),
    },
  ],
});

const TODAY = { isStaleDay: false };
const STALE = { isStaleDay: true };

describe("buildVisitsMetViewModel: team summary", () => {
  it("reports planned targets met, coverage and the doctor / chemist split", () => {
    assert.deepEqual(buildVisitsMetViewModel(splitSource(), null, TODAY).summary, { met: 12, planned: 30, pct: 40, doctorsMet: 8, chemistsMet: 4 });
  });

  it("nothing planned is a null percentage, never NaN or Infinity", () => {
    const base = asmSource();
    const source = { ...base, team_today: { ...base.team_today, planned: 0, completed: 0 } };
    const { summary } = buildVisitsMetViewModel(source, null, TODAY);
    assert.deepEqual([summary.met, summary.planned, summary.pct], [0, 0, null]);
  });

  it("more met than planned clamps to 100%", () => {
    const base = asmSource();
    const { summary } = buildVisitsMetViewModel({ ...base, team_today: { ...base.team_today, planned: 30, completed: 35 } }, null, TODAY);
    assert.equal(summary.pct, 100);
  });

  it("a real 0 split stays 0; an older cache without the split is null, never a fabricated 0", () => {
    const base = asmSource();
    const zero = buildVisitsMetViewModel({ ...base, team_today: { ...base.team_today, doctors_met: 0, chemists_met: 0 } }, null, TODAY).summary;
    assert.deepEqual([zero.doctorsMet, zero.chemistsMet], [0, 0]);
    const legacy = buildVisitsMetViewModel(base, null, TODAY).summary;
    assert.deepEqual([legacy.doctorsMet, legacy.chemistsMet], [null, null]);
  });
});

describe("buildVisitsMetViewModel: per-MR rows", () => {
  it("joins today's route status, maps areas from the territory and carries each MR's split", () => {
    const source = splitSource();
    const [a, b] = source.team_today.mrs as [MrRow, MrRow, MrRow];
    const territory = territoryFor([
      { mrId: a.mr_id, name: a.full_name, areas: ["Andheri West", "Bandra"] },
      { mrId: b.mr_id, name: b.full_name, areas: ["Powai"] },
    ]);
    const { rows } = buildVisitsMetViewModel(source, territory, TODAY);
    assert.deepEqual(
      rows.map((row) => [row.fullName, row.areaLabel, row.status, row.statusLabel, row.met, row.planned, row.pct, row.progressRatio, row.doctorsMet, row.chemistsMet, row.hasVisits]),
      [
        ["Asha Rao", "Andheri West +1", "ENDED", "Route ended", 10, 10, 100, 1, 6, 4, true],
        ["Bharat Shah", "Powai", "ON_ROUTE", "On Route", 2, 20, 10, 0.1, 2, 0, true],
        ["Chitra Nair", "No area assigned", "NOT_STARTED", "Not started", 0, 0, null, 0, 0, 0, false],
      ],
    );
  });

  it("sorts by met, then planned, then name", () => {
    const base = asmSource();
    const mrs = [
      mr({ full_name: "Zara Unplanned" }),
      mr({ full_name: "Yash Planned", planned: 5 }),
      mr({ full_name: "Bela Busy", planned: 8, completed: 3 }),
      mr({ full_name: "Arun Busy", planned: 8, completed: 3 }),
      mr({ full_name: "Kiran Top", planned: 4, completed: 4 }),
      mr({ full_name: "Om Bigger", planned: 12, completed: 3 }),
      mr({ full_name: "Anil Unplanned" }),
    ];
    const { rows } = buildVisitsMetViewModel({ ...base, team_today: { ...base.team_today, mrs }, routes_today: [] }, null, TODAY);
    assert.deepEqual(
      rows.map((row) => row.fullName),
      ["Kiran Top", "Om Bigger", "Arun Busy", "Bela Busy", "Yash Planned", "Anil Unplanned", "Zara Unplanned"],
    );
  });

  it("an MR who beat the plan clamps to 100% and a full bar", () => {
    const base = asmSource();
    const mrs = [mr({ full_name: "Over Achiever", planned: 10, completed: 12 })];
    const [row] = buildVisitsMetViewModel({ ...base, team_today: { ...base.team_today, mrs }, routes_today: [] }, null, TODAY).rows;
    assert.deepEqual([row?.pct, row?.progressRatio], [100, 1]);
  });

  it("an older cache without per-MR split reads null, never 0", () => {
    const [row] = buildVisitsMetViewModel(asmSource(), null, TODAY).rows;
    assert.deepEqual([row?.doctorsMet, row?.chemistsMet], [null, null]);
  });
});

describe("filterVisitsMetRows", () => {
  it("all, with visits and zero visits return the exact rows and counts", () => {
    const model = buildVisitsMetViewModel(splitSource(), null, TODAY);
    assert.deepEqual(model.counts, { all: 3, withVisits: 2, zeroVisits: 1 });
    assert.deepEqual(filterVisitsMetRows(model.rows, "all").map((row) => row.fullName), ["Asha Rao", "Bharat Shah", "Chitra Nair"]);
    assert.deepEqual(filterVisitsMetRows(model.rows, "with_visits").map((row) => row.fullName), ["Asha Rao", "Bharat Shah"]);
    assert.deepEqual(filterVisitsMetRows(model.rows, "zero_visits").map((row) => row.fullName), ["Chitra Nair"]);
  });

  it("an empty team yields empty lists and zero counts", () => {
    const base = asmSource();
    const model = buildVisitsMetViewModel({ ...base, team_today: { ...base.team_today, mrs: [] } }, null, TODAY);
    assert.deepEqual(model.counts, { all: 0, withVisits: 0, zeroVisits: 0 });
    assert.deepEqual(filterVisitsMetRows(model.rows, "all"), []);
  });
});

describe("formatDoctorChemistSplit", () => {
  it("formats real numbers, including 0", () => {
    assert.equal(formatDoctorChemistSplit(5, 3), "Doctors: 5 · Chemists: 3");
    assert.equal(formatDoctorChemistSplit(0, 0), "Doctors: 0 · Chemists: 0");
  });

  it("is null when either count is unknown", () => {
    assert.equal(formatDoctorChemistSplit(null, 3), null);
    assert.equal(formatDoctorChemistSplit(5, null), null);
    assert.equal(formatDoctorChemistSplit(null, null), null);
  });
});

describe("buildVisitsMetViewModel: snapshot from an earlier day", () => {
  it("blanks every count and route status so yesterday's visits never read as today's", () => {
    const model = buildVisitsMetViewModel(splitSource(), null, STALE);
    assert.deepEqual(model.summary, { met: null, planned: null, pct: null, doctorsMet: null, chemistsMet: null });
    assert.deepEqual(
      model.rows.map((row) => [row.fullName, row.status, row.statusLabel, row.met, row.planned, row.pct, row.progressRatio, row.doctorsMet, row.chemistsMet, row.hasVisits]),
      [
        ["Asha Rao", "UNKNOWN", "Status unknown", null, null, null, 0, null, null, false],
        ["Bharat Shah", "UNKNOWN", "Status unknown", null, null, null, 0, null, null, false],
        ["Chitra Nair", "UNKNOWN", "Status unknown", null, null, null, 0, null, null, false],
      ],
    );
    assert.deepEqual(model.counts, { all: 3, withVisits: 0, zeroVisits: 0 });
  });
});
