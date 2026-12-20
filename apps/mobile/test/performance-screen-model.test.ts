import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { MrPerformanceResponse } from "@dravya/shared";
import { formatDecimal, formatInr } from "../src/features/performance/format";
import {
  buildPerformanceView,
  formatTrendBadge,
  MONTH_TARGET_TITLE,
  NO_TARGET_MESSAGE,
  NO_VISITS_MESSAGE,
  performanceMonthNav,
  TODAY_HERO_TITLE,
  type TrendBadge,
} from "../src/features/performance/screen-model";

const FORBIDDEN = /reliability_r|quality_multiplier_q|is_quarantined|quarantine_reasons|\basm_/;

const metrics: MrPerformanceResponse["metrics"] = {
  doctorsMet: 2,
  doctorsPlanned: 22,
  chemistsMet: 1,
  chemistsPlanned: 8,
  coreDoctorsMet: 2,
  coreDoctorsTotal: 4,
  totalPob: 8000,
  activeFieldDays: 1,
  avgDoctorCallsPerDay: 2,
  samplesDistributed: 10,
};

const territory = {
  territoryId: "00000000-0000-4000-8000-000000000731",
  territoryName: "Bengaluru JAY",
  doctorsMet: 2,
  chemistsMet: 1,
  totalPob: 8000,
};

const comparison: MrPerformanceResponse["comparison"] = {
  previousMonthYear: "2026-11",
  previousPob: 0,
  previousDoctorsMet: 0,
  previousChemistsMet: 0,
  pobDeltaPercent: null,
  doctorsDeltaPercent: null,
  trend: "NO_BASELINE",
};

function response(over: Partial<MrPerformanceResponse> = {}): MrPerformanceResponse {
  return {
    period: "month",
    monthYear: "2026-12",
    target: null,
    metrics,
    territoryBreakdown: [territory],
    comparison,
    ...over,
  };
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [path] : [];
  });
}

const target = {
  monthYear: "2026-12",
  pobTarget: 100000,
  doctorCallTarget: 80,
  chemistCallTarget: 40,
  setByName: "ASM1",
};

describe("performance scorecard view", () => {
  it("shows month-to-date actuals when no ASM target is assigned", () => {
    const view = buildPerformanceView(response());
    assert.equal(view.hero.kind, "month-actuals");
    if (view.hero.kind !== "month-actuals") return;
    assert.equal(view.hero.monthLabel, "December 2026");
    assert.equal(view.hero.footnote, NO_TARGET_MESSAGE);
    assert.equal(view.hero.stats[0]?.value, formatInr(8000));
    assert.equal(view.hero.stats[0]?.label, "Month-to-Date POB");
    assert.equal(view.hero.stats[1]?.value, "2");
    assert.equal(view.hero.stats[1]?.label, "Doctors Met");
    assert.equal(view.hero.stats[2]?.value, "1");
    assert.equal(view.hero.stats[2]?.label, "Chemists Met");
    assert.equal(view.hero.trend.label, "No baseline in Nov 2026");
    assert.equal(view.hero.trend.tone, "none");
    assert.equal("title" in view.hero, false);
    assert.equal(JSON.stringify(view.hero).includes(TODAY_HERO_TITLE), false);
    assert.equal(view.kpis[0]?.value, "2 / 4");
    assert.equal(view.kpis[0]?.detail, "50%");
    assert.equal(view.kpis[0]?.progress, 50);
    assert.equal(view.kpis[1]?.value, "1");
    assert.equal(view.kpis[2]?.value, "2");
    assert.equal(view.kpis[3]?.value, "10");
    assert.equal(view.territories[0]?.name, "Bengaluru JAY");
    assert.equal(view.territories[0]?.doctorsMet, 2);
    assert.equal(view.territories[0]?.chemistsMet, 1);
    assert.equal(view.territories[0]?.pobText, formatInr(8000));
    assert.equal(view.territories[0]?.sharePercent, 100);
    assert.equal(view.territories[0]?.subtitle, "Doctors met 2 · Chemists met 1");
    assert.equal(view.emptyTerritories, null);
    assert.doesNotMatch(JSON.stringify(view), /(?<![0-9])0%/);
    assert.equal(FORBIDDEN.test(JSON.stringify(view)), false);
  });

  it("keeps This Month progress and Today's hustle as different heroes", () => {
    const month = buildPerformanceView(response({ target }));
    assert.equal(month.hero.kind, "month-target");
    if (month.hero.kind !== "month-target") return;
    assert.equal(month.hero.title, MONTH_TARGET_TITLE);
    assert.equal(month.hero.setByName, "ASM1");
    assert.equal(month.hero.achievementPercent, 5);
    assert.equal(month.hero.status, "Keep Pushing");
    assert.equal(month.hero.goals[0]?.percent, 8);
    assert.equal(month.hero.goals[1]?.percent, 3);
    assert.equal(month.hero.goals[2]?.percent, 3);
    assert.match(month.hero.goals[0]?.value ?? "", /₹\s?8,000 \/ ₹\s?1,00,000/);
    assert.equal(month.hero.goals[1]?.value, "2 / 80");

    const today = buildPerformanceView(response({ period: "today", target }));
    assert.equal(today.hero.kind, "today");
    if (today.hero.kind !== "today") return;
    assert.equal(today.hero.title, TODAY_HERO_TITLE);
    assert.match(today.hero.stats[0]?.value ?? "", /₹\s?8,000/);
    assert.equal(today.hero.stats[0]?.label, "Today's POB");
    assert.equal(today.hero.stats[1]?.label, "Doctors Met Today");
    assert.equal(today.hero.stats[1]?.value, "2");
    assert.equal(today.hero.stats[2]?.label, "Chemists Met Today");
    assert.equal(today.hero.stats[2]?.value, "1");
    assert.match(today.hero.footnote ?? "", /₹\s?1,00,000/);
    assert.match(today.hero.footnote ?? "", /80 doctor calls/);
    assert.doesNotMatch(today.hero.footnote ?? "", /%/);
    assert.equal(JSON.stringify(today.hero).includes(MONTH_TARGET_TITLE), false);
    assert.equal(JSON.stringify(today.hero).includes("Month-to-Date"), false);
    assert.equal(FORBIDDEN.test(JSON.stringify(today)), false);

    const todayOpen = buildPerformanceView(response({ period: "today" }));
    assert.equal(todayOpen.hero.kind, "today");
    if (todayOpen.hero.kind !== "today") return;
    assert.equal(todayOpen.hero.footnote, null);
    assert.equal("trend" in todayOpen.hero, false);
    assert.equal(JSON.stringify(todayOpen.hero).includes(MONTH_TARGET_TITLE), false);

    const onTrack = buildPerformanceView(
      response({
        target,
        metrics: { ...metrics, totalPob: 50000, doctorsMet: 40, chemistsMet: 20 },
      }),
    );
    assert.equal(onTrack.hero.kind, "month-target");
    if (onTrack.hero.kind === "month-target") {
      assert.equal(onTrack.hero.achievementPercent, 50);
      assert.equal(onTrack.hero.status, "On Track");
    }

    const achieved = buildPerformanceView(
      response({
        target,
        metrics: { ...metrics, totalPob: 100000, doctorsMet: 80, chemistsMet: 40 },
      }),
    );
    assert.equal(achieved.hero.kind, "month-target");
    if (achieved.hero.kind === "month-target") {
      assert.equal(achieved.hero.achievementPercent, 100);
      assert.equal(achieved.hero.status, "Target Achieved");
    }

    const empty = buildPerformanceView(response({ territoryBreakdown: [] }));
    assert.equal(empty.emptyTerritories, NO_VISITS_MESSAGE);
    assert.equal(empty.territories.length, 0);
  });

  it("formats rupees and averages without inventing a percent for a zero target", () => {
    assert.match(formatInr(100000), /₹\s?1,00,000/);
    assert.match(formatInr(68400), /₹\s?68,400/);
    assert.match(formatInr(125000.5), /₹\s?1,25,000\.50/);
    assert.equal(formatDecimal(2), "2");
    assert.equal(formatDecimal(2.5), "2.5");
    assert.equal(formatDecimal(10), "10");
    const zeroTarget = buildPerformanceView(
      response({
        target: { monthYear: "2026-12", pobTarget: 0, doctorCallTarget: 0, chemistCallTarget: 0, setByName: "ASM1" },
      }),
    );
    assert.equal(zeroTarget.hero.kind, "month-target");
    if (zeroTarget.hero.kind !== "month-target") return;
    assert.equal(zeroTarget.hero.achievementPercent, null);
    assert.equal(zeroTarget.hero.status, null);
    assert.ok(zeroTarget.hero.goals.every((goal) => goal.percent === null));
    assert.equal(FORBIDDEN.test(JSON.stringify(zeroTarget)), false);
  });

  it("shows only the goals the ASM set: a POB-only target has one goal, one percent and a clean Today strip", () => {
    const pobOnly = { ...target, pobTarget: 75000, doctorCallTarget: 0, chemistCallTarget: 0 };
    const month = buildPerformanceView(response({ target: pobOnly, metrics: { ...metrics, totalPob: 30000 } }));
    assert.equal(month.hero.kind, "month-target");
    if (month.hero.kind !== "month-target") return;
    assert.deepEqual(
      month.hero.goals.map((goal) => goal.label),
      ["POB Target"],
    );
    assert.equal(month.hero.goals[0]?.percent, 40);
    assert.equal(month.hero.achievementPercent, 40, "the average covers only the POB goal");
    assert.equal(month.hero.status, "Keep Pushing");
    assert.doesNotMatch(JSON.stringify(month.hero), /Doctor Calls|Chemist Calls/);

    const today = buildPerformanceView(response({ period: "today", target: pobOnly }));
    assert.equal(today.hero.kind, "today");
    if (today.hero.kind !== "today") return;
    assert.match(today.hero.footnote ?? "", /^December 2026 target · ₹\s?75,000$/);
    assert.doesNotMatch(today.hero.footnote ?? "", /doctor calls|chemist calls/);

    const callsOnly = buildPerformanceView(response({ target: { ...target, pobTarget: 0, doctorCallTarget: 40, chemistCallTarget: 0 } }));
    if (callsOnly.hero.kind !== "month-target") return assert.fail("calls-only target keeps the target hero");
    assert.deepEqual(
      callsOnly.hero.goals.map((goal) => goal.label),
      ["Doctor Calls"],
    );
    assert.equal(callsOnly.hero.achievementPercent, 5);
  });

  it("keeps every goal bar and Today segment when all three targets are set", () => {
    const full = { ...target, pobTarget: 75000, doctorCallTarget: 40, chemistCallTarget: 20 };
    const month = buildPerformanceView(response({ target: full, metrics: { ...metrics, totalPob: 30000, doctorsMet: 20, chemistsMet: 5 } }));
    if (month.hero.kind !== "month-target") return assert.fail("expected the target hero");
    assert.deepEqual(
      month.hero.goals.map((goal) => [goal.label, goal.percent]),
      [
        ["POB Target", 40],
        ["Doctor Calls", 50],
        ["Chemist Calls", 25],
      ],
    );
    assert.equal(month.hero.achievementPercent, 38);

    const today = buildPerformanceView(response({ period: "today", target: full }));
    if (today.hero.kind !== "today") return assert.fail("expected the today hero");
    assert.match(today.hero.footnote ?? "", /^December 2026 target · ₹\s?75,000 · 40 doctor calls · 20 chemist calls$/);
  });

  it("an all-zero target stays safe: no NaN, no percent, no empty goal list", () => {
    const zero = { ...target, pobTarget: 0, doctorCallTarget: 0, chemistCallTarget: 0 };
    const month = buildPerformanceView(response({ target: zero }));
    if (month.hero.kind !== "month-target") return assert.fail("expected the target hero");
    assert.equal(month.hero.goals.length, 3);
    assert.equal(month.hero.achievementPercent, null);
    assert.equal(month.hero.status, null);
    const today = buildPerformanceView(response({ period: "today", target: zero }));
    for (const view of [month, today]) assert.doesNotMatch(JSON.stringify(view), /NaN|Infinity/);
  });

  it("renders the previous-month pill and stops the month bar at six IST months", () => {
    const badge = (trend: TrendBadge["tone"], percent: number | null, previousPob = 1000): MrPerformanceResponse["comparison"] => ({
      previousMonthYear: trend === "none" ? "2025-12" : "2026-11",
      previousPob,
      previousDoctorsMet: previousPob === 0 ? 0 : 8,
      previousChemistsMet: 2,
      pobDeltaPercent: previousPob === 0 ? null : percent,
      doctorsDeltaPercent: previousPob === 0 ? percent : 10,
      trend: trend === "up" ? "UP" : trend === "down" ? "DOWN" : trend === "flat" ? "FLAT" : "NO_BASELINE",
    });

    const up = buildPerformanceView(response({ comparison: badge("up", 24) }));
    assert.equal(up.hero.kind, "month-actuals");
    if (up.hero.kind === "month-actuals") assert.equal(up.hero.trend.label, "↑ 24% vs Nov 2026 · Better than last month");

    const down = buildPerformanceView(response({ target, comparison: badge("down", -12) }));
    assert.equal(down.hero.kind, "month-target");
    if (down.hero.kind === "month-target") {
      assert.equal(down.hero.trend.tone, "down");
      assert.equal(down.hero.trend.label, "↓ 12% vs Nov 2026 · Lower than last month");
    }

    assert.equal(formatTrendBadge(badge("flat", 0)).label, "Same as Nov 2026");
    assert.equal(formatTrendBadge(badge("none", null, 0)).label, "No baseline in Dec 2025");
    const callsOnly = formatTrendBadge({
      previousMonthYear: "2026-11",
      previousPob: 0,
      previousDoctorsMet: 4,
      previousChemistsMet: 1,
      pobDeltaPercent: null,
      doctorsDeltaPercent: 50,
      trend: "UP",
    });
    assert.equal(callsOnly.label, "↑ 50% vs Nov 2026 · Better than last month");

    const current = performanceMonthNav("2026-12", "2026-12");
    assert.equal(current.label, "December 2026");
    assert.equal(current.canGoNewer, false);
    assert.equal(current.canGoOlder, true);

    const oldest = performanceMonthNav("2026-07", "2026-12");
    assert.equal(oldest.label, "July 2026");
    assert.equal(oldest.canGoOlder, false);
    assert.equal(oldest.canGoNewer, true);

    const middle = performanceMonthNav("2026-09", "2026-12");
    assert.equal(middle.canGoOlder, true);
    assert.equal(middle.canGoNewer, true);

    const january = performanceMonthNav("2025-08", "2026-01");
    assert.equal(january.monthYear, "2025-08");
    assert.equal(january.label, "August 2025");
    assert.equal(january.canGoOlder, false);
    assert.equal(performanceMonthNav("2026-01", "2026-01").canGoNewer, false);

    assert.equal(performanceMonthNav("2027-02", "2026-12").monthYear, "2026-12");
    assert.equal(performanceMonthNav("2020-01", "2026-12").monthYear, "2026-07");
    assert.equal(performanceMonthNav("2020-01", "2026-12").canGoOlder, false);
  });

  it("does not mention internal scoring fields in the planner or performance source", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const files = [
      ...walk(join(src, "features", "planner")),
      ...walk(join(src, "features", "performance")),
      join(src, "storage", "planner-events.ts"),
      join(src, "storage", "insight-cache.ts"),
      join(src, "app", "(mr)", "planner.tsx"),
      join(src, "app", "(mr)", "performance.tsx"),
    ];
    for (const file of files) {
      assert.doesNotMatch(readFileSync(file, "utf8"), FORBIDDEN, file);
    }
    const hero = readFileSync(join(src, "features", "performance", "performance-hero.tsx"), "utf8");
    const screen = readFileSync(join(src, "features", "performance", "performance-screen.tsx"), "utf8");
    const bar = readFileSync(join(src, "features", "performance", "performance-month-bar.tsx"), "utf8");
    const tokens = readFileSync(join(src, "theme", "tokens.ts"), "utf8");
    assert.match(hero, /month-target/);
    assert.match(hero, /month-actuals/);
    assert.match(hero, /kind === "today"/);
    assert.match(hero, /TrendPill/);
    assert.match(hero, /trend\.label/);
    assert.doesNotMatch(hero, /bottom:\s*-/);
    assert.doesNotMatch(hero, /width:\s*168/);
    assert.match(tokens, /heroGlow: "rgba\(230, 182, 44, 0\.12\)"/);
    assert.match(screen, /PerformanceMonthBar/);
    assert.match(screen, /canGoOlder/);
    assert.match(screen, /canGoNewer/);
    assert.match(bar, /disabled=\{!canGoOlder\}/);
    assert.match(bar, /disabled=\{!canGoNewer\}/);
    assert.match(bar, /Previous month/);
    assert.match(bar, /Next month/);
  });
});
