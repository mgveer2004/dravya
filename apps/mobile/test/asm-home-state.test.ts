import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { z } from "zod";
import type { ApiClient } from "../src/api/client";
import { createEndpoints } from "../src/api/endpoints";
import type { AsmHomeSource, BellCard } from "../src/api/read-models";
import { alertSentence } from "../src/features/asm/asm-labels";
import { buildAsmHome, JOINT_VISIT_WINDOW_MINUTES, rankTeam, resolveBellCards, splitEod, visitRate, visitsMetCaption } from "../src/home/asm-home-state";
import { runMigrations } from "../src/storage/database";
import { createHomeData, toBellCard } from "../src/sync/home-data";
import { formatIstDateTime } from "../src/utils/ist-date";
import { createTempSqliteDriver } from "./support/fakes";
import { asmMrAreas, asmSource, TODAY, USER_ID, uuid } from "./support/home-fixtures";

const NOW = new Date("2026-12-07T05:00:00.000Z"); // 10:30 AM IST

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const card = (overrides: Partial<BellCard> = {}): BellCard => ({
  id: uuid(),
  mr_user_id: uuid(),
  mr_name: "Asha Rao",
  target_type: "DOCTOR",
  target_name: "Dr. Mehta",
  status: "PENDING",
  window_started_at: "2026-12-07T04:50:00.000Z",
  window_expires_at: "2026-12-07T05:20:00.000Z",
  ...overrides,
});

describe("buildAsmHome: pending approvals", () => {
  it("adds profiles + links + today's ad-hoc stops into one total, keeping each count", () => {
    const view = buildAsmHome(asmSource({ entity_approvals: { pending: 4, has_more: false }, link_approvals: { pending: 3, has_more: false } }), NOW);
    assert.deepEqual(view.approvals, { adHoc: 2, profiles: 4, links: 3, total: 9, capped: false });
  });

  it("flags a full queue page as capped and drops yesterday's ad-hoc count from the total", () => {
    const base = asmSource({ entity_approvals: { pending: 100, has_more: true } });
    assert.equal(buildAsmHome(base, NOW).approvals.capped, true);
    assert.equal(buildAsmHome(asmSource({ link_approvals: { pending: 100, has_more: true } }), NOW).approvals.capped, true);

    const stale = buildAsmHome({ ...base, ist_date: "2026-12-06" }, NOW);
    assert.equal(stale.approvals.adHoc, null);
    assert.equal(stale.approvals.total, 101);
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

  it("orders soonest-expiring first and carries MR and target straight from the card", () => {
    const later = card({ mr_name: "Later", window_expires_at: "2026-12-07T05:25:00.000Z" });
    const sooner = card({ mr_name: "Sooner", target_type: "CHEMIST", target_name: "Apollo", window_expires_at: "2026-12-07T05:10:00.000Z" });
    const views = resolveBellCards([later, sooner], NOW);
    assert.deepEqual(views.map((v) => v.mrName), ["Sooner", "Later"]);
    assert.equal(views[0]?.targetName, "Apollo");
    assert.equal(views[0]?.targetType, "CHEMIST");
  });

  it("is evaluated at render time: the same snapshot loses the card once it expires", () => {
    const source = asmSource({ bell_cards: [card()] });
    assert.equal(buildAsmHome(source, NOW).bellCards.length, 1);
    assert.equal(buildAsmHome(source, new Date("2026-12-07T05:20:01.000Z")).bellCards.length, 0);
  });
});

describe("buildAsmHome: team status, Active MRs and EOD", () => {
  it("derives each MR's status, targets, areas and Benched flag", () => {
    const source = asmSource();
    const view = buildAsmHome(source, NOW, asmMrAreas(source));
    const byName = Object.fromEntries(view.team.map((row) => [row.name, row]));
    assert.equal(byName["Asha Rao"]?.status, "COMPLETED");
    assert.equal(byName["Asha Rao"]?.met, 10);
    assert.deepEqual(byName["Asha Rao"]?.areaNames, ["Andheri West", "Bandra"]);
    assert.equal(byName["Bharat Shah"]?.status, "ON_ROUTE");
    assert.equal(byName["Bharat Shah"]?.planned, 20);
    assert.equal(byName["Bharat Shah"]?.diverted, 3);
    assert.equal(byName["Chitra Nair"]?.status, "NO_ROUTE");
    assert.equal(byName["Chitra Nair"]?.benched, true);
    assert.deepEqual(byName["Chitra Nair"]?.areaNames, []);
    // Unscheduled MRs surface first, finished ones last.
    assert.deepEqual(view.team.map((r) => r.name), ["Chitra Nair", "Bharat Shah", "Asha Rao"]);
  });

  it("marks planned (not started) and off-day routes, and ignores unpublished drafts", () => {
    const base = asmSource();
    const [a, b, c] = base.team_today.mrs;
    assert.ok(a && b && c);
    const view = buildAsmHome(
      asmSource({
        ...base,
        routes_today: [
          { mr_id: a.mr_id, day_type: "WORKDAY", published: true, route_started_at: null, route_ended_at: null, stop_total: 6, stop_completed: 0 },
          { mr_id: b.mr_id, day_type: "LEAVE", published: true, route_started_at: null, route_ended_at: null, stop_total: 0, stop_completed: 0 },
          { mr_id: c.mr_id, day_type: "WORKDAY", published: false, route_started_at: null, route_ended_at: null, stop_total: 4, stop_completed: 0 },
        ],
      }),
      NOW,
    );
    const byName = Object.fromEntries(view.team.map((row) => [row.name, row.status]));
    assert.deepEqual(byName, { "Asha Rao": "PLANNED", "Bharat Shah": "OFF_DAY", "Chitra Nair": "NO_ROUTE" });
  });

  it("Active MRs counts only MRs on a route right now, over the larger of mr_count and the roster", () => {
    assert.deepEqual(buildAsmHome(asmSource(), NOW).kpi.activeMrs, { onRoute: 1, ended: 1, total: 3, caption: "1 on field · 1 done" });
    const base = asmSource();
    assert.deepEqual(buildAsmHome({ ...base, team_today: { ...base.team_today, mr_count: 5 } }, NOW).kpi.activeMrs?.onRoute, 1);
    assert.deepEqual(buildAsmHome({ ...base, team_today: { ...base.team_today, mr_count: 5 } }, NOW).kpi.activeMrs?.total, 5);
  });

  it("a finished route no longer counts as active: 0 / N with 'X finished today'", () => {
    const base = asmSource();
    const [a] = base.team_today.mrs;
    assert.ok(a);
    const finished = buildAsmHome(
      asmSource({
        team_today: { ...base.team_today, mr_count: 1, mrs: [a] },
        routes_today: [{ mr_id: a.mr_id, day_type: "WORKDAY", published: true, route_started_at: "2026-12-07T03:00:00.000Z", route_ended_at: "2026-12-07T04:30:00.000Z", stop_total: 10, stop_completed: 10 }],
      }),
      NOW,
    ).kpi.activeMrs;
    assert.deepEqual(finished, { onRoute: 0, ended: 1, total: 1, caption: "1 finished today" });
  });

  it("Active MRs caption: on field, not started, or no MRs", () => {
    const base = asmSource();
    const allOut = base.routes_today.map((route) => ({ ...route, route_ended_at: null }));
    assert.deepEqual(buildAsmHome({ ...base, routes_today: allOut }, NOW).kpi.activeMrs, { onRoute: 2, ended: 0, total: 3, caption: "On field right now" });
    assert.equal(buildAsmHome(asmSource({ routes_today: [] }), NOW).kpi.activeMrs?.caption, "Not started yet");
    const empty = asmSource({ team_today: { ...base.team_today, mr_count: 0, mrs: [] }, routes_today: [] });
    assert.deepEqual(buildAsmHome(empty, NOW).kpi.activeMrs, { onRoute: 0, ended: 0, total: 0, caption: "No MRs assigned" });
  });

  it("an unpublished draft with a start time never counts as active", () => {
    const base = asmSource();
    const drafts = base.routes_today.map((route) => ({ ...route, published: false, route_ended_at: null }));
    assert.equal(buildAsmHome({ ...base, routes_today: drafts }, NOW).kpi.activeMrs?.onRoute, 0);
  });

  it("EOD: an ended route is submitted, a planned or running route is pending, the rest owe none", () => {
    const view = buildAsmHome(asmSource(), NOW);
    assert.deepEqual(view.kpi.eod, { submitted: 1, pending: 1 });
    const split = splitEod(view.team);
    assert.deepEqual(split.submitted.map((r) => r.name), ["Asha Rao"]);
    assert.deepEqual(split.pending.map((r) => r.name), ["Bharat Shah"]);
    assert.deepEqual(split.noEod.map((r) => r.name), ["Chitra Nair"]);
  });

  it("a snapshot from an earlier day never claims today's status, targets, Active MRs or EOD", () => {
    const view = buildAsmHome({ ...asmSource(), ist_date: "2026-12-06" }, NOW);
    assert.equal(view.kpi.activeMrs, null);
    assert.equal(view.kpi.visitsToday, null);
    assert.equal(view.kpi.eod, null);
    assert.ok(view.team.every((row) => row.status === "UNKNOWN" && row.met === 0 && row.planned === 0));
  });

  it("uses the IST day, not the UTC day, to decide what is 'today'", () => {
    // 23:30 UTC on 6 Dec is already 7 Dec, 5:00 AM in IST.
    const view = buildAsmHome(asmSource(), new Date("2026-12-06T23:30:00.000Z"));
    assert.equal(view.stale, false);
    assert.equal(view.kpi.activeMrs?.total, 3);
  });
});

describe("Visits Met: rate and consistent totals", () => {
  it("0 visits never reads 100%: nothing planned is null, nothing met is 0%", () => {
    assert.equal(visitRate(0, 0), null);
    assert.equal(visitRate(0, 7), 0);
    assert.equal(visitRate(3, 7), 43);
    assert.equal(visitRate(7, 7), 100);
    assert.equal(visitRate(9, 7), 100, "clamped");

    const base = asmSource();
    const empty = buildAsmHome(
      asmSource({
        team_today: { ...base.team_today, planned: 0, completed: 0, mrs: base.team_today.mrs.map((mr) => ({ ...mr, planned: 0, completed: 0 })) },
        team_mtd: { planned: 0, completed: 0, did_not_meet: 0 },
      }),
      NOW,
    );
    assert.deepEqual(empty.kpi.visitsToday, { met: 0, planned: 0, rate: null, doctorsMet: null, chemistsMet: null });
    assert.equal(empty.kpi.mtd?.rate, null);

    const noneMet = buildAsmHome(asmSource({ team_today: { ...base.team_today, planned: 7, completed: 0 }, team_mtd: { planned: 7, completed: 0, did_not_meet: 4 } }), NOW);
    assert.equal(noneMet.kpi.visitsToday?.rate, 0);
    assert.equal(noneMet.kpi.mtd?.rate, 0);
  });

  it("the Visits Met tile equals the sum of the My Team Today rows (same unit: planned route targets)", () => {
    const view = buildAsmHome(asmSource(), NOW);
    const sum = view.team.reduce((acc, row) => ({ met: acc.met + row.met, planned: acc.planned + row.planned }), { met: 0, planned: 0 });
    assert.deepEqual(sum, { met: 12, planned: 30 });
    assert.deepEqual(view.kpi.visitsToday, { met: 12, planned: 30, rate: 40, doctorsMet: null, chemistsMet: null });
  });

  it("carries the team doctor / chemist split: a real 0 stays 0, an older cache without it is null", () => {
    const base = asmSource();
    const split = buildAsmHome(asmSource({ team_today: { ...base.team_today, doctors_met: 8, chemists_met: 4 } }), NOW).kpi.visitsToday;
    assert.deepEqual([split?.doctorsMet, split?.chemistsMet], [8, 4]);
    const zero = buildAsmHome(asmSource({ team_today: { ...base.team_today, completed: 0, doctors_met: 0, chemists_met: 0 } }), NOW).kpi.visitsToday;
    assert.deepEqual([zero?.doctorsMet, zero?.chemistsMet], [0, 0]);
    const stale = buildAsmHome(asmSource({ ist_date: "2026-12-06", team_today: { ...base.team_today, doctors_met: 8, chemists_met: 4 } }), NOW);
    assert.equal(stale.kpi.visitsToday, null);
  });

  it("Visits Met caption: split once something is met, else the planned-target rate; yesterday's snapshot stays generic", () => {
    const tally = { met: 12, planned: 30, rate: 40, doctorsMet: 8, chemistsMet: 4 };
    assert.equal(visitsMetCaption(tally), "8 Dr · 4 Ch met");
    assert.equal(visitsMetCaption({ ...tally, doctorsMet: null, chemistsMet: null }), "40% of planned targets");
    assert.equal(visitsMetCaption({ ...tally, met: 0, rate: 0, doctorsMet: 0, chemistsMet: 0 }), "0% of planned targets");
    assert.equal(visitsMetCaption({ met: 0, planned: 0, rate: null, doctorsMet: 0, chemistsMet: 0 }), "no targets planned");
    assert.equal(visitsMetCaption(null), "planned targets today");
  });

  it("MTD is met / planned targets month to date, plus did-not-meet", () => {
    assert.deepEqual(buildAsmHome(asmSource(), NOW).kpi.mtd, { met: 90, planned: 120, rate: 75, didNotMeet: 10, pobTotalInr: null, pobOrdersCount: null });
    assert.equal(buildAsmHome({ ...asmSource(), ist_date: "2026-11-30" }, NOW).kpi.mtd, null);
  });

  it("MTD POB comes from team_mtd: a real ₹0 stays 0, an older cache without it is null (shown as —)", () => {
    const base = asmSource();
    const withPob = buildAsmHome(asmSource({ team_mtd: { ...base.team_mtd, pob_total_inr: 6900, pob_orders_count: 3 } }), NOW).kpi.mtd;
    assert.deepEqual([withPob?.pobTotalInr, withPob?.pobOrdersCount], [6900, 3]);
    const zero = buildAsmHome(asmSource({ team_mtd: { ...base.team_mtd, pob_total_inr: 0, pob_orders_count: 0 } }), NOW).kpi.mtd;
    assert.deepEqual([zero?.pobTotalInr, zero?.pobOrdersCount], [0, 0]);
    const legacy = buildAsmHome(base, NOW).kpi.mtd;
    assert.deepEqual([legacy?.pobTotalInr, legacy?.pobOrdersCount], [null, null]);
  });
});

describe("Field alerts from an older snapshot", () => {
  const alert = {
    id: uuid(),
    alert_type: "RED_ALERT" as const,
    subject_user_id: uuid(),
    subject_name: "Asha Rao",
    target_name: "Dr. Mehta",
    distance_meters: 120,
    occurred_at: "2026-12-06T18:16:00.000Z",
  };

  it("today's snapshot passes its alerts through", () => {
    assert.deepEqual(buildAsmHome(asmSource({ field_alerts: [alert] }), NOW).fieldAlerts, [alert]);
  });

  it("alert cards carry the full IST date and time", () => {
    assert.equal(formatIstDateTime("2026-12-17T18:16:00.000Z"), "17 Dec, 11:46 PM");
  });

  it("a prior-day cache never shows yesterday's alerts as today's: unavailable (null), not an empty 'no alerts'", () => {
    const view = buildAsmHome(asmSource({ ist_date: "2026-12-06", field_alerts: [alert] }), NOW);
    assert.equal(view.stale, true);
    assert.equal(view.fieldAlerts, null);
  });
});

describe("My Team Today ranking", () => {
  it("Visits ranks by targets met, then planned, then name; bars are met / planned", () => {
    const ranked = rankTeam(buildAsmHome(asmSource(), NOW).team, "VISITS");
    assert.deepEqual(ranked.map((r) => [r.name, r.value, r.progress]), [
      ["Asha Rao", 10, 1],
      ["Bharat Shah", 2, 0.1],
      ["Chitra Nair", 0, 0],
    ]);
  });

  it("team rows carry today's POB straight from team_today.mrs[]: a real ₹0 stays 0, an older cache is null", () => {
    const byName = Object.fromEntries(buildAsmHome(pobSource(), NOW).team.map((row) => [row.name, [row.pobTotalInr, row.pobOrdersCount]]));
    assert.deepEqual(byName, { "Asha Rao": [1200, 2], "Bharat Shah": [2400, 1], "Chitra Nair": [0, 0] });
    assert.ok(buildAsmHome(asmSource(), NOW).team.every((row) => row.pobTotalInr === null && row.pobOrdersCount === null));
    assert.ok(buildAsmHome({ ...pobSource(), ist_date: "2026-12-06" }, NOW).team.every((row) => row.pobTotalInr === null && row.pobOrdersCount === null));
  });

  it("POB ranks by rupees, then orders, then name, with unknown last; bars are the share of the top POB", () => {
    const ranked = rankTeam(buildAsmHome(pobSource(), NOW).team, "POB");
    assert.deepEqual(ranked.map((r) => [r.name, r.value, r.progress]), [
      ["Bharat Shah", 2400, 1],
      ["Asha Rao", 1200, 0.5],
      ["Chitra Nair", 0, 0],
    ]);

    const base = pobSource();
    const [a, b, c] = base.team_today.mrs as [MrRow, MrRow, MrRow];
    const mrs = [
      { ...a, pob_total_inr: 500, pob_orders_count: 1 },
      { ...b, pob_total_inr: 500, pob_orders_count: 3 },
      { ...c, pob_total_inr: undefined, pob_orders_count: undefined },
    ];
    const tied = buildAsmHome({ ...base, team_today: { ...base.team_today, mrs } }, NOW);
    assert.deepEqual(rankTeam(tied.team, "POB").map((r) => [r.name, r.value]), [
      ["Bharat Shah", 500],
      ["Asha Rao", 500],
      ["Chitra Nair", null],
    ]);
  });

  it("an older cache without POB ranks everyone as unknown (—), by name, with empty bars", () => {
    const ranked = rankTeam(buildAsmHome(asmSource(), NOW).team, "POB");
    assert.deepEqual(ranked.map((r) => [r.name, r.value, r.progress]), [
      ["Asha Rao", null, 0],
      ["Bharat Shah", null, 0],
      ["Chitra Nair", null, 0],
    ]);
  });
});

type MrRow = AsmHomeSource["team_today"]["mrs"][number];

/** The fixture team with today's POB: Asha ₹1,200 / 2 orders, Bharat ₹2,400 / 1 order, Chitra a real ₹0. */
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

describe("Today's POB KPI tile (replaces Pending Approvals)", () => {
  it("shows the team's real rupees and order count from team_today", () => {
    assert.deepEqual(buildAsmHome(pobSource(), NOW).kpi.pobToday, { totalInr: 3600, ordersCount: 3, value: "₹3,600", caption: "3 orders today" });
    const base = asmSource();
    const one = buildAsmHome(asmSource({ team_today: { ...base.team_today, pob_total_inr: 6900, pob_orders_count: 1 } }), NOW).kpi.pobToday;
    assert.deepEqual([one.value, one.caption], ["₹6,900", "1 order today"]);
  });

  it("a real ₹0 stays ₹0 with 'No orders yet'", () => {
    const base = asmSource();
    const zero = buildAsmHome(asmSource({ team_today: { ...base.team_today, pob_total_inr: 0, pob_orders_count: 0 } }), NOW).kpi.pobToday;
    assert.deepEqual(zero, { totalInr: 0, ordersCount: 0, value: "₹0", caption: "No orders yet" });
  });

  it("a same-day cache without POB reads — with a refresh hint, never a fabricated ₹0", () => {
    assert.deepEqual(buildAsmHome(asmSource(), NOW).kpi.pobToday, { totalInr: null, ordersCount: null, value: "—", caption: "Pull down to refresh" });
  });

  it("a snapshot from an earlier day reads —, never yesterday's rupees", () => {
    const stale = buildAsmHome({ ...pobSource(), ist_date: "2026-12-06" }, NOW);
    assert.deepEqual(stale.kpi.pobToday, { totalInr: null, ordersCount: null, value: "—", caption: "from valid visits today" });
  });

  it("the KPI grid no longer carries approvals, while the urgent strip and tab badge still get every pending count", () => {
    const view = buildAsmHome(pobSource(), NOW);
    assert.equal("approvals" in view.kpi, false);
    assert.deepEqual(view.approvals, { adHoc: 2, profiles: 4, links: 1, total: 7, capped: false });
  });
});

describe("Field alert copy", () => {
  it("describes Red and Yellow alerts from the alert row only", () => {
    const base = { id: uuid(), subject_user_id: uuid(), subject_name: "Asha Rao", target_name: "Dr. Mehta", distance_meters: 182.4, occurred_at: `${TODAY}T05:00:00.000Z` };
    assert.equal(alertSentence({ ...base, alert_type: "RED_ALERT" }), "Asha Rao left Dr. Mehta without submitting (182 m from the pin).");
    assert.equal(
      alertSentence({ ...base, alert_type: "YELLOW_ALERT", target_name: null, distance_meters: null }),
      "Asha Rao stayed near a planned stop for 30+ minutes without finishing.",
    );
  });
});

/* -------------------------------------------------------------------------- */
/* loadAsmHome over the real endpoints                                         */
/* -------------------------------------------------------------------------- */

const kpi = (overrides: Record<string, number> = {}) => ({
  planned: 0,
  completed: 0,
  did_not_meet: 0,
  mr_diverted: 0,
  left_without_submit: 0,
  eod_auto_divert: 0,
  still_planned: 0,
  ad_hoc_approved: 0,
  ad_hoc_pending: 0,
  ad_hoc_rejected: 0,
  unanswered_warnings: 0,
  ...overrides,
});
const chemists = { new_chemists: 0, existing_chemists: 0, converted_in_period: 0 };
const MR_ID = uuid();

function respond(path: string): unknown {
  if (path.startsWith("/api/reports/team-summary")) {
    return {
      from: TODAY,
      to: TODAY,
      totals: { kpi: kpi({ planned: 7, completed: 0, ad_hoc_pending: 1 }), chemists },
      asms: [{ asm: { id: USER_ID, full_name: "Ravi ASM", employee_code: null }, mr_count: 1, kpi: kpi({ planned: 7 }), chemists }],
      mrs: [{ mr: { id: MR_ID, full_name: "Asha Rao", employee_code: "MR-001" }, asm_id: USER_ID, assigned_area_count: 1, kpi: kpi({ planned: 7 }), chemists }],
      next_cursor: null,
    };
  }
  if (path.startsWith("/api/routes")) return { from: TODAY, to: TODAY, items: [], next_cursor: null };
  if (path.startsWith("/api/approvals")) return { items: [], next_cursor: null };
  if (path.startsWith("/api/link-requests")) {
    return { items: [{ id: uuid(), status: "PENDING_APPROVAL", created_at: `${TODAY}T04:00:00.000Z`, doctor: { id: uuid(), name: "Dr. Mehta" } }], next_cursor: null };
  }
  if (path.startsWith("/api/joint-visits")) {
    return {
      items: [
        {
          id: uuid(),
          route_plan_id: uuid(),
          route_plan_stop_id: uuid(),
          mr_user_id: MR_ID,
          mr_name: "Asha Rao",
          asm_user_id: USER_ID,
          target_type: "DOCTOR",
          doctor_id: uuid(),
          chemist_id: null,
          target_name: "Dr. Mehta",
          pin_latitude: 12.93,
          pin_longitude: 77.58,
          window_started_at: "2026-12-07T04:50:00.000Z",
          window_expires_at: "2026-12-07T05:20:00.000Z",
          status: "PENDING",
          asm_distance_meters: null,
          asm_accuracy_meters: null,
          asm_captured_at: null,
          coaching_note: null,
          answered_at: null,
          created_at: "2026-12-07T04:50:00.000Z",
        },
      ],
      nextCursor: null,
    };
  }
  if (path.startsWith("/api/alerts")) return { items: [], nextCursor: null };
  if (path.startsWith("/api/my-planner")) {
    return {
      items: [{ id: uuid(), title: "Review Jayanagar plan", notes: null, starts_at: "2026-12-08T04:00:00.000Z", ends_at: "2026-12-08T05:00:00.000Z", is_all_day: false }],
      next_cursor: null,
    };
  }
  throw new Error(`unexpected request ${path}`);
}

async function loadAsmHomeOnce() {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  const db = await temp.driver.open("asm-home.db");
  await runMigrations(db);
  const paths: string[] = [];
  const request = (async (path: string, options: { schema: z.ZodType }) => {
    paths.push(path);
    return options.schema.parse(respond(path));
  }) as ApiClient["request"];
  const homeData = createHomeData({ getDb: async () => db, endpoints: createEndpoints({ request }), now: () => NOW });
  const loaded = await homeData.loadAsmHome(USER_ID);
  return { loaded, paths };
}

describe("loadAsmHome: one parallel batch, no lookup burst", () => {
  it("makes 0 doctor / chemist detail lookups and 0 /api/my-territories calls", async () => {
    const { paths } = await loadAsmHomeOnce();
    assert.equal(paths.filter((path) => /^\/api\/(doctors|chemists)\//.test(path)).length, 0);
    assert.equal(paths.filter((path) => path.startsWith("/api/my-territories")).length, 0);
    assert.equal(paths.length, 8);
    assert.ok(paths.includes("/api/link-requests?status=PENDING_APPROVAL&limit=100"));
    assert.ok(paths.some((path) => path.startsWith(`/api/alerts?from=${TODAY}&to=${TODAY}`)));
    assert.ok(paths.some((path) => path.startsWith("/api/my-planner?from=")));
  });

  it("renders bell cards straight from the joint-visit payload and reuses the team ad-hoc count", async () => {
    const { loaded } = await loadAsmHomeOnce();
    const view = buildAsmHome(loaded.data, NOW);
    assert.equal(view.bellCards.length, 1);
    assert.equal(view.bellCards[0]?.targetName, "Dr. Mehta");
    assert.deepEqual(view.approvals, { adHoc: 1, profiles: 0, links: 1, total: 2, capped: false });
    assert.deepEqual(view.kpi.visitsToday, { met: 0, planned: 7, rate: 0, doctorsMet: null, chemistsMet: null });
    assert.deepEqual(view.fieldAlerts, []);
    assert.equal(view.upcoming?.[0]?.title, "Review Jayanagar plan");
  });

  it("toBellCard drops the ASM's GPS proof and coaching notes before anything is cached", () => {
    const projected = toBellCard({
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
      coaching_note: "private note",
    } as never);
    assert.equal(projected.target_name, "Dr. Mehta");
    assert.ok(!("asm_latitude" in projected));
    assert.ok(!("coaching_note" in projected));
    assert.ok(!("micro_area_name" in projected));
  });
});
