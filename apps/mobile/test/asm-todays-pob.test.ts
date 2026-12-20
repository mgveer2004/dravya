import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AsmHomeSource, MyTerritoriesResponse } from "../src/api/read-models";
import {
  buildTodaysPobViewModel,
  filterTodaysPobRows,
  formatOrdersCount,
  todaysPobCaption,
  todaysPobSummaryLine,
} from "../src/features/asm/asm-todays-pob";
import { asmSource, uuid } from "./support/home-fixtures";

type MrRow = AsmHomeSource["team_today"]["mrs"][number];

/** The fixture team (Asha route ended, Bharat on route, Chitra no route) with today's POB: ₹1,200 + ₹2,400 + a real ₹0. */
function pobSource(): AsmHomeSource {
  const base = asmSource();
  const [a, b, c] = base.team_today.mrs as [MrRow, MrRow, MrRow];
  return {
    ...base,
    team_today: {
      ...base.team_today,
      pob_total_inr: 3600,
      pob_orders_count: 3,
      mrs: [
        { ...a, pob_total_inr: 1200, pob_orders_count: 2 },
        { ...b, pob_total_inr: 2400, pob_orders_count: 1 },
        { ...c, pob_total_inr: 0, pob_orders_count: 0 },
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

describe("buildTodaysPobViewModel: team summary", () => {
  it("reports the team's rupees, orders and how many MRs booked", () => {
    assert.deepEqual(buildTodaysPobViewModel(pobSource(), null, TODAY).summary, { totalInr: 3600, ordersCount: 3, mrsWithPob: 2, totalMrs: 3 });
  });

  it("a real ₹0 stays 0; an older cache without POB is null, never a fabricated 0", () => {
    const base = asmSource();
    const zero = buildTodaysPobViewModel({ ...base, team_today: { ...base.team_today, pob_total_inr: 0, pob_orders_count: 0 } }, null, TODAY).summary;
    assert.deepEqual(zero, { totalInr: 0, ordersCount: 0, mrsWithPob: 0, totalMrs: 3 });
    const legacy = buildTodaysPobViewModel(base, null, TODAY);
    assert.deepEqual(legacy.summary, { totalInr: null, ordersCount: null, mrsWithPob: 0, totalMrs: 3 });
    assert.equal(legacy.hasPobData, false);
  });

  it("a team total of ₹0 never produces NaN shares", () => {
    const base = pobSource();
    const mrs = base.team_today.mrs.map((row) => ({ ...row, pob_total_inr: 0, pob_orders_count: 0 }));
    const model = buildTodaysPobViewModel({ ...base, team_today: { ...base.team_today, pob_total_inr: 0, pob_orders_count: 0, mrs } }, null, TODAY);
    assert.ok(model.rows.every((row) => row.sharePct === null && !row.hasPob));
  });
});

describe("buildTodaysPobViewModel: per-MR rows", () => {
  it("joins today's route status, maps areas from the territory and computes each MR's share of the team", () => {
    const source = pobSource();
    const [a, b] = source.team_today.mrs as [MrRow, MrRow, MrRow];
    const territory = territoryFor([
      { mrId: a.mr_id, name: a.full_name, areas: ["Andheri West", "Bandra"] },
      { mrId: b.mr_id, name: b.full_name, areas: ["Powai"] },
    ]);
    const { rows } = buildTodaysPobViewModel(source, territory, TODAY);
    assert.deepEqual(
      rows.map((row) => [row.fullName, row.areaLabel, row.status, row.statusLabel, row.pobTotalInr, row.pobOrdersCount, row.sharePct, row.hasPob]),
      [
        ["Bharat Shah", "Powai", "ON_ROUTE", "On Route", 2400, 1, 67, true],
        ["Asha Rao", "Andheri West +1", "ENDED", "Route ended", 1200, 2, 33, true],
        ["Chitra Nair", "No area assigned", "NOT_STARTED", "Not started", 0, 0, null, false],
      ],
    );
  });

  it("sorts by rupees, then orders, then name, with unknown POB last", () => {
    const base = asmSource();
    const mrs = [
      mr({ full_name: "Zara Unknown" }),
      mr({ full_name: "Yash Zero", pob_total_inr: 0, pob_orders_count: 0 }),
      mr({ full_name: "Bela Tied", pob_total_inr: 800, pob_orders_count: 2 }),
      mr({ full_name: "Arun Tied", pob_total_inr: 800, pob_orders_count: 2 }),
      mr({ full_name: "Om More Orders", pob_total_inr: 800, pob_orders_count: 4 }),
      mr({ full_name: "Kiran Top", pob_total_inr: 5000, pob_orders_count: 1 }),
      mr({ full_name: "Anil Unknown" }),
    ];
    const source = { ...base, team_today: { ...base.team_today, pob_total_inr: 7400, pob_orders_count: 9, mrs }, routes_today: [] };
    assert.deepEqual(
      buildTodaysPobViewModel(source, null, TODAY).rows.map((row) => row.fullName),
      ["Kiran Top", "Om More Orders", "Arun Tied", "Bela Tied", "Yash Zero", "Anil Unknown", "Zara Unknown"],
    );
  });

  it("a single MR with all the team's POB is a 100% share; a per-MR amount above a truncated team total clamps to 100", () => {
    const base = asmSource();
    const solo = [mr({ full_name: "Solo", pob_total_inr: 900, pob_orders_count: 1 })];
    const [row] = buildTodaysPobViewModel({ ...base, team_today: { ...base.team_today, pob_total_inr: 900, mrs: solo }, routes_today: [] }, null, TODAY).rows;
    assert.equal(row?.sharePct, 100);
    const [over] = buildTodaysPobViewModel({ ...base, team_today: { ...base.team_today, pob_total_inr: 500, mrs: solo }, routes_today: [] }, null, TODAY).rows;
    assert.equal(over?.sharePct, 100);
  });
});

describe("filterTodaysPobRows", () => {
  it("all, with POB and no POB return the exact rows and counts, and partition the team", () => {
    const model = buildTodaysPobViewModel(pobSource(), null, TODAY);
    assert.deepEqual(model.counts, { all: 3, withPob: 2, noPob: 1 });
    assert.equal(model.counts.withPob + model.counts.noPob, model.counts.all);
    assert.equal(model.hasPobData, true);
    assert.deepEqual(filterTodaysPobRows(model.rows, "all").map((row) => row.fullName), ["Bharat Shah", "Asha Rao", "Chitra Nair"]);
    assert.deepEqual(filterTodaysPobRows(model.rows, "with_pob").map((row) => row.fullName), ["Bharat Shah", "Asha Rao"]);
    assert.deepEqual(filterTodaysPobRows(model.rows, "no_pob").map((row) => row.fullName), ["Chitra Nair"]);
  });

  it("an empty team yields empty lists and zero counts", () => {
    const base = asmSource();
    const model = buildTodaysPobViewModel({ ...base, team_today: { ...base.team_today, mrs: [] } }, null, TODAY);
    assert.deepEqual(model.counts, { all: 0, withPob: 0, noPob: 0 });
    assert.deepEqual(model.summary.totalMrs, 0);
    assert.deepEqual(filterTodaysPobRows(model.rows, "all"), []);
  });
});

describe("caption helpers", () => {
  it("formatOrdersCount: unknown, 0, 1 and N orders", () => {
    assert.equal(formatOrdersCount(null), null);
    assert.equal(formatOrdersCount(0), "No orders yet");
    assert.equal(formatOrdersCount(1), "1 order");
    assert.equal(formatOrdersCount(7), "7 orders");
  });

  it("todaysPobCaption: orders today, no orders, a refresh hint on an older same-day cache, generic on a stale day", () => {
    assert.equal(todaysPobCaption({ totalInr: 3600, ordersCount: 3, isStaleDay: false }), "3 orders today");
    assert.equal(todaysPobCaption({ totalInr: 900, ordersCount: 1, isStaleDay: false }), "1 order today");
    assert.equal(todaysPobCaption({ totalInr: 0, ordersCount: 0, isStaleDay: false }), "No orders yet");
    assert.equal(todaysPobCaption({ totalInr: null, ordersCount: null, isStaleDay: false }), "Pull down to refresh");
    assert.equal(todaysPobCaption({ totalInr: 3600, ordersCount: 3, isStaleDay: true }), "from valid visits today");
  });

  it("todaysPobSummaryLine: orders and MRs booked, no orders, refresh hint, or an em dash on a stale day", () => {
    const model = buildTodaysPobViewModel(pobSource(), null, TODAY);
    assert.equal(todaysPobSummaryLine(model.summary, false), "3 orders · 2 of 3 MRs booked");
    assert.equal(todaysPobSummaryLine({ totalInr: 900, ordersCount: 1, mrsWithPob: 1, totalMrs: 1 }, false), "1 order · 1 of 1 MR booked");
    assert.equal(todaysPobSummaryLine({ totalInr: 0, ordersCount: 0, mrsWithPob: 0, totalMrs: 3 }, false), "No orders booked yet today");
    assert.equal(todaysPobSummaryLine({ totalInr: null, ordersCount: null, mrsWithPob: 0, totalMrs: 3 }, false), "Pull down to refresh POB");
    assert.equal(todaysPobSummaryLine({ totalInr: null, ordersCount: null, mrsWithPob: 0, totalMrs: 3 }, true), "—");
  });
});

describe("buildTodaysPobViewModel: snapshot from an earlier day", () => {
  it("blanks every amount and route status so yesterday's orders never read as today's", () => {
    const model = buildTodaysPobViewModel(pobSource(), null, STALE);
    assert.deepEqual(model.summary, { totalInr: null, ordersCount: null, mrsWithPob: 0, totalMrs: 3 });
    assert.deepEqual(
      model.rows.map((row) => [row.fullName, row.status, row.statusLabel, row.pobTotalInr, row.pobOrdersCount, row.sharePct, row.hasPob]),
      [
        ["Asha Rao", "UNKNOWN", "Status unknown", null, null, null, false],
        ["Bharat Shah", "UNKNOWN", "Status unknown", null, null, null, false],
        ["Chitra Nair", "UNKNOWN", "Status unknown", null, null, null, false],
      ],
    );
    assert.deepEqual(model.counts, { all: 3, withPob: 0, noPob: 0 });
    assert.equal(model.hasPobData, false);
  });
});
