import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BellCard } from "../src/api/read-models";
import { buildAsmHome, JOINT_VISIT_WINDOW_MINUTES, resolveBellCards } from "../src/home/asm-home-state";
import { buildMrKpiSnapshot, toBellCard } from "../src/sync/home-data";
import { asmSource, TODAY, uuid } from "./support/home-fixtures";

const NOW = new Date("2026-12-07T05:00:00.000Z"); // 10:30 AM IST

const card = (overrides: Partial<BellCard> = {}): BellCard => ({
  id: uuid(),
  mr_user_id: uuid(),
  mr_name: "Asha Rao",
  target_type: "DOCTOR",
  target_name: "Dr. Mehta",
  micro_area_name: "Lokhandwala",
  status: "PENDING",
  window_started_at: "2026-12-07T04:50:00.000Z",
  window_expires_at: "2026-12-07T05:20:00.000Z",
  ...overrides,
});

describe("buildAsmHome: pending approvals split", () => {
  it("keeps Ad-Hoc Stops and New Doctor / Chemist counts separate", () => {
    const view = buildAsmHome(asmSource({ entity_approvals: { pending: 4, has_more: false } }), NOW);
    assert.equal(view.approvals.adHocCount, 2);
    assert.equal(view.approvals.newEntityCount, 4);
    assert.equal(view.approvals.newEntityCountCapped, false);
  });

  it("flags a full queue page as capped and hides yesterday's ad-hoc count", () => {
    const base = asmSource({ entity_approvals: { pending: 100, has_more: true } });
    assert.equal(buildAsmHome(base, NOW).approvals.newEntityCountCapped, true);

    const stale = buildAsmHome({ ...base, ist_date: "2026-12-06" }, NOW);
    assert.equal(stale.approvals.adHocCount, null);
    assert.equal(stale.approvals.newEntityCount, 100);
    assert.equal(stale.stale, true);
  });
});

describe("resolveBellCards: 30-minute joint-visit window", () => {
  it("counts down in whole minutes, rounding up", () => {
    const [first] = resolveBellCards([card()], NOW);
    assert.equal(first?.minutesLeft, 20);
    assert.equal(resolveBellCards([card()], new Date("2026-12-07T05:19:10.000Z"))[0]?.minutesLeft, 1);
    assert.equal(resolveBellCards([card()], new Date("2026-12-07T04:50:00.000Z"))[0]?.minutesLeft, JOINT_VISIT_WINDOW_MINUTES);
  });

  it("hides expired windows and anything that is no longer PENDING", () => {
    const cards = [
      card({ window_expires_at: "2026-12-07T05:00:00.000Z" }), // expires exactly now
      card({ window_expires_at: "2026-12-07T04:59:00.000Z" }),
      card({ status: "EXPIRED" }),
      card({ status: "NO" }),
      card({ status: "JOINT_VISIT" }),
      card({ window_expires_at: "garbage" }),
      card({ mr_name: "Live One" }),
    ];
    assert.deepEqual(resolveBellCards(cards, NOW).map((c) => c.mrName), ["Live One"]);
  });

  it("orders soonest-expiring first and carries MR, target and Micro-Area", () => {
    const later = card({ mr_name: "Later", window_expires_at: "2026-12-07T05:25:00.000Z" });
    const sooner = card({ mr_name: "Sooner", target_type: "CHEMIST", target_name: "Apollo", micro_area_name: null, window_expires_at: "2026-12-07T05:10:00.000Z" });
    const views = resolveBellCards([later, sooner], NOW);
    assert.deepEqual(views.map((v) => v.mrName), ["Sooner", "Later"]);
    assert.equal(views[0]?.targetName, "Apollo");
    assert.equal(views[0]?.targetType, "CHEMIST");
    assert.equal(views[0]?.microAreaName, null);
  });

  it("is evaluated at render time: the same snapshot loses the card once it expires", () => {
    const source = asmSource({ bell_cards: [card()] });
    assert.equal(buildAsmHome(source, NOW).bellCards.length, 1);
    assert.equal(buildAsmHome(source, new Date("2026-12-07T05:20:01.000Z")).bellCards.length, 0);
  });
});

describe("buildAsmHome: MR route coverage and team list", () => {
  it("coverage is MRs with a published route today over team size, and highlights the unscheduled", () => {
    const view = buildAsmHome(asmSource(), NOW);
    assert.deepEqual(view.coverage, { planned: 2, total: 3, unscheduled: 1 });
  });

  it("full coverage has nothing unscheduled", () => {
    const base = asmSource();
    const [a, b, c] = base.team_today.mrs;
    assert.ok(a && b && c);
    const full = asmSource({
      ...base,
      routes_today: [
        ...base.routes_today,
        { mr_id: c.mr_id, day_type: "WORKDAY", published: true, route_started_at: null, route_ended_at: null, stop_total: 5, stop_completed: 0 },
      ],
    });
    assert.deepEqual(buildAsmHome(full, NOW).coverage, { planned: 3, total: 3, unscheduled: 0 });
  });

  it("ignores unpublished drafts and uses the larger of mr_count and the roster", () => {
    const base = asmSource();
    const draftOnly = asmSource({ ...base, routes_today: base.routes_today.map((r) => ({ ...r, published: false })), team_today: { ...base.team_today, mr_count: 5 } });
    assert.deepEqual(buildAsmHome(draftOnly, NOW).coverage, { planned: 0, total: 5, unscheduled: 5 });
  });

  it("derives each MR's status, progress, areas and Benched flag", () => {
    const view = buildAsmHome(asmSource(), NOW);
    const byName = Object.fromEntries(view.team.map((row) => [row.name, row]));
    assert.equal(byName["Asha Rao"]?.status, "COMPLETED");
    assert.equal(byName["Asha Rao"]?.stopsCompleted, 10);
    assert.deepEqual(byName["Asha Rao"]?.areaNames, ["Andheri West", "Bandra"]);
    assert.equal(byName["Bharat Shah"]?.status, "ON_ROUTE");
    assert.equal(byName["Bharat Shah"]?.stopsTotal, 20);
    assert.equal(byName["Chitra Nair"]?.status, "NO_ROUTE");
    assert.equal(byName["Chitra Nair"]?.benched, true);
    assert.equal(byName["Asha Rao"]?.benched, false);
    // Unscheduled MRs surface first, finished ones last.
    assert.deepEqual(view.team.map((r) => r.name), ["Chitra Nair", "Bharat Shah", "Asha Rao"]);
  });

  it("marks planned (not started) and off-day routes", () => {
    const base = asmSource();
    const [a, b] = base.team_today.mrs;
    assert.ok(a && b);
    const view = buildAsmHome(
      asmSource({
        ...base,
        routes_today: [
          { mr_id: a.mr_id, day_type: "WORKDAY", published: true, route_started_at: null, route_ended_at: null, stop_total: 6, stop_completed: 0 },
          { mr_id: b.mr_id, day_type: "LEAVE", published: true, route_started_at: null, route_ended_at: null, stop_total: 0, stop_completed: 0 },
        ],
      }),
      NOW,
    );
    const byName = Object.fromEntries(view.team.map((row) => [row.name, row.status]));
    assert.equal(byName["Asha Rao"], "PLANNED");
    assert.equal(byName["Bharat Shah"], "OFF_DAY");
  });

  it("a snapshot from an earlier day never claims today's route status or coverage", () => {
    const view = buildAsmHome({ ...asmSource(), ist_date: "2026-12-06" }, NOW);
    assert.equal(view.coverage, null);
    assert.equal(view.kpi.teamVisitsToday, null);
    assert.ok(view.team.every((row) => row.status === "UNKNOWN"));
  });
});

describe("buildAsmHome: team KPIs", () => {
  it("computes visits today, MTD visits and the team met rate", () => {
    const view = buildAsmHome(asmSource(), NOW);
    assert.deepEqual(view.kpi.teamVisitsToday, { done: 12, planned: 30 });
    assert.equal(view.kpi.mtdTeamVisits, 90);
    assert.equal(view.kpi.teamMetRate, 90);
  });

  it("has no met rate before any visit and flags truncated rosters", () => {
    const base = asmSource();
    const view = buildAsmHome(asmSource({ team_mtd: { completed: 0, did_not_meet: 0 }, team_today: { ...base.team_today, mrs_truncated: true } }), NOW);
    assert.equal(view.kpi.teamMetRate, null);
    assert.equal(view.teamTruncated, true);
  });

  it("uses the IST day, not the UTC day, to decide what is 'today'", () => {
    // 23:30 UTC on 6 Dec is already 7 Dec, 5:00 AM in IST.
    const view = buildAsmHome(asmSource(), new Date("2026-12-06T23:30:00.000Z"));
    assert.equal(view.stale, false);
    assert.equal(view.coverage?.total, 3);
  });
});

describe("home-data builders", () => {
  it("buildMrKpiSnapshot reduces the shared summary to the three KPI cards", () => {
    const snapshot = buildMrKpiSnapshot(
      {
        from: "2026-12-01",
        to: TODAY,
        mr: null,
        mr_count: 1,
        totals: { planned: 40, completed: 31, did_not_meet: 4 },
        days: [
          { date: "2026-12-06", planned: 5, completed: 5, did_not_meet: 0 },
          { date: TODAY, planned: 8, completed: 3, did_not_meet: 1 },
        ],
      } as never,
      TODAY,
    );
    assert.deepEqual(snapshot, { ist_date: TODAY, today_planned: 8, today_completed: 3, mtd_visits: 31, mtd_did_not_meet: 4 });
  });

  it("buildMrKpiSnapshot reports 0 / 0 for today when the API returns no row for today", () => {
    const snapshot = buildMrKpiSnapshot({ totals: { planned: 0, completed: 0, did_not_meet: 0 }, days: [] } as never, TODAY);
    assert.equal(snapshot.today_planned, 0);
    assert.equal(snapshot.today_completed, 0);
  });
  it("toBellCard drops the ASM's GPS proof and coaching notes before anything is cached", () => {
    const projected = toBellCard(
      {
        id: uuid(),
        mr_user_id: uuid(),
        mr_name: "Asha Rao",
        target_type: "DOCTOR",
        target_name: "Dr. Mehta",
        status: "PENDING",
        window_started_at: "2026-12-07T04:50:00.000Z",
        window_expires_at: "2026-12-07T05:20:00.000Z",
        asm_latitude: 19.1,
        asm_longitude: 72.8,
        coaching_notes: "private note",
      } as never,
      "Versova",
    );
    assert.equal(projected.micro_area_name, "Versova");
    assert.ok(!("asm_latitude" in projected));
    assert.ok(!("coaching_notes" in projected));
  });
});
