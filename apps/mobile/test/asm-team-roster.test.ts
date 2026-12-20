import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AsmHomeSource, MyTerritoriesResponse } from "../src/api/read-models";
import { formatInr } from "../src/features/performance/format";
import {
  buildTeamRoster,
  filterTeamRoster,
  formatAreaCodeLabel,
  formatRosterStats,
  initialsOf,
  mrAreaCodesMap,
  teamRosterSubtitle,
} from "../src/features/asm/asm-team-roster";
import { asmSource, uuid } from "./support/home-fixtures";

type MrRow = AsmHomeSource["team_today"]["mrs"][number];
type AsmArea = Extract<MyTerritoriesResponse, { role: "ASM" }>["zones"][number]["areas"][number];

const area = (code: string, name: string, mr: { id: string; full_name: string; employee_code?: string | null } | null): AsmArea => ({
  id: uuid(),
  code,
  name,
  micro_areas: [{ id: uuid(), name: `${name} Market` }],
  mr: mr ? { employee_code: null, ...mr } : null,
  needs_mr: mr === null,
});

const territoryOf = (...zones: AsmArea[][]): MyTerritoriesResponse => ({
  role: "ASM",
  zones: zones.map((areas, index) => ({ id: uuid(), name: `Zone ${index + 1}`, region: { id: uuid(), code: "BLR", name: "Bengaluru" }, areas })),
});

/** The fixture team (Asha, Bharat, Chitra) with today's POB, plus a territory: Asha on 3 Areas, Bharat on 1, Chitra on none, one vacant Area. */
function fixture() {
  const base = asmSource();
  const [a, b, c] = base.team_today.mrs as [MrRow, MrRow, MrRow];
  const source: AsmHomeSource = {
    ...base,
    team_today: {
      ...base.team_today,
      mrs: [
        { ...c, pob_total_inr: 0, pob_orders_count: 0 },
        { ...a, pob_total_inr: 1200, pob_orders_count: 2 },
        { ...b, pob_total_inr: 2400, pob_orders_count: 1 },
      ],
    },
  };
  const asha = { id: a.mr_id, full_name: a.full_name };
  const territory = territoryOf([
    area("BLR-JAY-02", "Jayanagar 4th Block", asha),
    area("BLR-JAY-01", "Jayanagar", asha),
    area("BLR-BSK-01", "Banashankari", asha),
    area("BLR-KOR-01", "Koramangala", { id: b.mr_id, full_name: b.full_name }),
    area("BLR-HSR-01", "HSR Layout", null),
  ]);
  return { source, territory, a, b, c };
}

const TODAY = { isStaleDay: false };

describe("mrAreaCodesMap", () => {
  it("maps each MR to their Area codes and names, sorted by code, skipping vacant Areas", () => {
    const { territory, a, b } = fixture();
    const map = mrAreaCodesMap(territory);
    assert.deepEqual(map.get(a.mr_id), [
      { code: "BLR-BSK-01", name: "Banashankari" },
      { code: "BLR-JAY-01", name: "Jayanagar" },
      { code: "BLR-JAY-02", name: "Jayanagar 4th Block" },
    ]);
    assert.deepEqual(map.get(b.mr_id), [{ code: "BLR-KOR-01", name: "Koramangala" }]);
    assert.equal(map.size, 2, "the vacant HSR Layout Area maps to no one");
  });

  it("falls back to the Area name when the code is blank, and deduplicates repeated codes", () => {
    const mr = { id: uuid(), full_name: "Devi" };
    const map = mrAreaCodesMap(territoryOf([area("  ", "Whitefield", mr), area("BLR-JAY-01", "Jayanagar", mr)], [area("BLR-JAY-01", "Jayanagar", mr)]));
    assert.deepEqual(map.get(mr.id), [
      { code: "BLR-JAY-01", name: "Jayanagar" },
      { code: "Whitefield", name: "Whitefield" },
    ]);
  });

  it("is empty for a missing or MR-shaped territory", () => {
    assert.equal(mrAreaCodesMap(null).size, 0);
    assert.equal(mrAreaCodesMap({ role: "MR", areas: [] }).size, 0);
  });
});

describe("formatAreaCodeLabel", () => {
  it("single, multiple, assigned-but-not-cached and unassigned", () => {
    assert.equal(formatAreaCodeLabel([{ code: "BLR-JAY-01", name: "Jayanagar" }]), "BLR-JAY-01");
    assert.equal(
      formatAreaCodeLabel([
        { code: "BLR-JAY-01", name: "Jayanagar" },
        { code: "BLR-JAY-02", name: "Jayanagar 4th Block" },
        { code: "BLR-BSK-01", name: "Banashankari" },
      ]),
      "BLR-JAY-01 +2",
    );
    assert.equal(formatAreaCodeLabel([], 2), "2 areas");
    assert.equal(formatAreaCodeLabel([], 1), "1 area");
    assert.equal(formatAreaCodeLabel([]), "Unassigned");
  });
});

describe("initialsOf", () => {
  it("single word, multi word, extra whitespace and blank", () => {
    assert.equal(initialsOf("Asha"), "A");
    assert.equal(initialsOf("asha rao"), "AR");
    assert.equal(initialsOf("Kiran Kumar Reddy"), "KR");
    assert.equal(initialsOf("   bharat    shah  "), "BS");
    assert.equal(initialsOf("   "), "?");
  });
});

describe("buildTeamRoster", () => {
  it("builds A-to-Z cards with initials, employee code, Area code label, searchable Areas and today's stats", () => {
    const { source, territory } = fixture();
    const roster = buildTeamRoster(source, territory, TODAY);
    assert.equal(roster.zoneLabel, "BLR-ZONE-1");
    assert.equal(roster.mrCount, 3);
    assert.deepEqual(
      roster.rows.map((row) => [row.fullName, row.initials, row.employeeCode, row.areaCodeLabel]),
      [
        ["Asha Rao", "AR", "MR-001", "BLR-BSK-01 +2"],
        ["Bharat Shah", "BS", "MR-002", "BLR-KOR-01"],
        ["Chitra Nair", "CN", "MR-003", "Unassigned"],
      ],
    );
    const [asha, bharat, chitra] = roster.rows;
    assert.deepEqual(asha?.searchableAreas, ["BLR-BSK-01", "Banashankari", "BLR-JAY-01", "Jayanagar", "BLR-JAY-02", "Jayanagar 4th Block"]);
    assert.deepEqual(asha?.stats, { periodLabel: "Today", visitsMet: 10, visitsPlanned: 10, pobTotalInr: 1200, pobOrdersCount: 2 });
    assert.deepEqual(bharat?.stats, { periodLabel: "Today", visitsMet: 2, visitsPlanned: 20, pobTotalInr: 2400, pobOrdersCount: 1 });
    assert.deepEqual(chitra?.stats, { periodLabel: "Today", visitsMet: 0, visitsPlanned: 0, pobTotalInr: 0, pobOrdersCount: 0 });
  });

  it("never shows a vacant Area as a roster row", () => {
    const { source, territory } = fixture();
    const roster = buildTeamRoster(source, territory, TODAY);
    assert.equal(roster.rows.some((row) => row.searchableAreas.includes("HSR Layout") || row.searchableAreas.includes("BLR-HSR-01")), false);
    assert.equal(roster.rows.length, source.team_today.mrs.length);
  });

  it("includes an MR assigned in the territory but missing from today's team rows, with unknown stats", () => {
    const { source, territory } = fixture();
    const extra = { id: uuid(), full_name: "Arjun Mehta", employee_code: "MR-009" };
    const withExtra = territoryOf([...(territory.role === "ASM" ? (territory.zones[0]?.areas ?? []) : []), area("BLR-WHF-01", "Whitefield", extra)]);
    const roster = buildTeamRoster(source, withExtra, TODAY);
    assert.deepEqual(roster.rows.map((row) => row.fullName), ["Arjun Mehta", "Asha Rao", "Bharat Shah", "Chitra Nair"]);
    const [arjun] = roster.rows;
    assert.equal(arjun?.employeeCode, "MR-009");
    assert.equal(arjun?.areaCodeLabel, "BLR-WHF-01");
    assert.deepEqual(arjun?.stats, { periodLabel: "Today", visitsMet: null, visitsPlanned: null, pobTotalInr: null, pobOrdersCount: null });
    assert.equal(roster.mrCount, 4);
  });

  it("an earlier day's snapshot blanks today's numbers to null, never yesterday's values", () => {
    const { source, territory } = fixture();
    const roster = buildTeamRoster(source, territory, { isStaleDay: true });
    assert.ok(roster.rows.every((row) => row.stats.visitsMet === null && row.stats.visitsPlanned === null && row.stats.pobTotalInr === null && row.stats.pobOrdersCount === null));
    assert.equal(roster.rows.length, 3, "the roster itself stays");
  });

  it("an older cache without POB keeps visits and leaves POB null", () => {
    const roster = buildTeamRoster(asmSource(), null, TODAY);
    const [asha] = roster.rows;
    assert.deepEqual(asha?.stats, { periodLabel: "Today", visitsMet: 10, visitsPlanned: 10, pobTotalInr: null, pobOrdersCount: null });
    assert.equal(asha?.areaCodeLabel, "2 areas", "assigned Areas not cached yet read as a count, not Unassigned");
    assert.equal(roster.zoneLabel, null);
  });

  it("sorts case-insensitively by name, then employee code (nulls last), then id", () => {
    const base = asmSource();
    const row = (full_name: string, employee_code: string | null, mr_id = uuid()): MrRow => ({
      mr_id,
      full_name,
      employee_code,
      assigned_area_count: 0,
      planned: 0,
      completed: 0,
      did_not_meet: 0,
      mr_diverted: 0,
    });
    const mrs = [row("ravi", null), row("Ravi", "MR-020"), row("Ravi", "MR-010"), row("anil", null), row("Zoya", null)];
    const roster = buildTeamRoster({ team_today: { ...base.team_today, mrs } }, null, TODAY);
    assert.deepEqual(
      roster.rows.map((r) => `${r.fullName}/${r.employeeCode ?? "-"}`),
      ["anil/-", "Ravi/MR-010", "Ravi/MR-020", "ravi/-", "Zoya/-"],
    );
  });

  it("an empty team (no source rows, no territory MRs) is an empty roster; several zones read as a count", () => {
    const base = asmSource();
    const empty = buildTeamRoster({ team_today: { ...base.team_today, mrs: [] } }, territoryOf([area("BLR-HSR-01", "HSR Layout", null)], []), TODAY);
    assert.deepEqual(empty, { zoneLabel: "2 zones", mrCount: 0, rows: [] });
  });
});

describe("filterTeamRoster", () => {
  const roster = () => {
    const { source, territory } = fixture();
    return buildTeamRoster(source, territory, TODAY).rows;
  };
  const names = (rows: { fullName: string }[]) => rows.map((row) => row.fullName);

  it("a blank or whitespace query returns every row", () => {
    const rows = roster();
    assert.deepEqual(filterTeamRoster(rows, ""), rows);
    assert.deepEqual(filterTeamRoster(rows, "   "), rows);
  });

  it("matches name, partial Area code, Area name and employee code, case-insensitively", () => {
    const rows = roster();
    assert.deepEqual(names(filterTeamRoster(rows, "  bharat ")), ["Bharat Shah"]);
    assert.deepEqual(names(filterTeamRoster(rows, "jay-01")), ["Asha Rao"]);
    assert.deepEqual(names(filterTeamRoster(rows, "KORAMANGALA")), ["Bharat Shah"]);
    assert.deepEqual(names(filterTeamRoster(rows, "jayanagar")), ["Asha Rao"]);
    assert.deepEqual(names(filterTeamRoster(rows, "mr-003")), ["Chitra Nair"]);
    assert.deepEqual(names(filterTeamRoster(rows, "blr-")), ["Asha Rao", "Bharat Shah"]);
  });

  it("returns an empty list on no match, including a vacant Area's code", () => {
    const rows = roster();
    assert.deepEqual(filterTeamRoster(rows, "nobody"), []);
    assert.deepEqual(filterTeamRoster(rows, "HSR"), []);
  });
});

describe("roster captions", () => {
  it("teamRosterSubtitle: singular, plural and no zone yet", () => {
    assert.equal(teamRosterSubtitle({ zoneLabel: "DEV-ZONE", mrCount: 1 }), "DEV-ZONE · 1 MR");
    assert.equal(teamRosterSubtitle({ zoneLabel: "BLR-ZONE-1", mrCount: 12 }), "BLR-ZONE-1 · 12 MRs");
    assert.equal(teamRosterSubtitle({ zoneLabel: null, mrCount: 0 }), "0 MRs");
  });

  it("formatRosterStats: visits and POB, no visits planned, unknown POB, and an em dash when nothing is known", () => {
    const stats = { periodLabel: "Today" as const, visitsMet: 3, visitsPlanned: 7, pobTotalInr: 1200, pobOrdersCount: 2 };
    assert.equal(formatRosterStats(stats), `Today: 3 / 7 visits · ${formatInr(1200)} POB`);
    assert.equal(formatRosterStats({ ...stats, visitsMet: 0, visitsPlanned: 0, pobTotalInr: 0 }), `Today: No visits planned · ${formatInr(0)} POB`);
    assert.equal(formatRosterStats({ ...stats, pobTotalInr: null, pobOrdersCount: null }), "Today: 3 / 7 visits · — POB");
    assert.equal(formatRosterStats({ periodLabel: "Today", visitsMet: null, visitsPlanned: null, pobTotalInr: null, pobOrdersCount: null }), "Today: —");
  });
});
