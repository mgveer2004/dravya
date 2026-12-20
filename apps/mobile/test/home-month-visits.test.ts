import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { MrPerformanceResponse } from "@dravya/shared";
import { buildPerformanceView } from "../src/features/performance/screen-model";
import { mergeMonthVisits } from "../src/home/live-progress";
import { resolveMrKpi } from "../src/home/mr-home-state";
import { runMigrations } from "../src/storage/database";
import { buildMrKpiSnapshot, createHomeData, metVisitCount, type HomeDataDeps } from "../src/sync/home-data";
import { createTempSqliteDriver } from "./support/fakes";
import { TODAY, USER_ID } from "./support/home-fixtures";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const NOW = new Date(`${TODAY}T06:30:00.000Z`); // 12:00 IST

function performance(period: "month" | "today", doctorsMet: number, chemistsMet: number): MrPerformanceResponse {
  return {
    period,
    monthYear: TODAY.slice(0, 7),
    target: null,
    metrics: {
      doctorsMet,
      doctorsPlanned: 0,
      chemistsMet,
      chemistsPlanned: 0,
      coreDoctorsMet: 0,
      coreDoctorsTotal: 0,
      totalPob: 6768,
      activeFieldDays: 2,
      avgDoctorCallsPerDay: 1.5,
      samplesDistributed: 0,
    },
    territoryBreakdown: [],
    comparison: {
      previousMonthYear: "2026-11",
      previousPob: 0,
      previousDoctorsMet: 0,
      previousChemistsMet: 0,
      pobDeltaPercent: null,
      doctorsDeltaPercent: null,
      trend: "NO_BASELINE",
    },
  };
}

async function homeDataWith(responses: { month: MrPerformanceResponse; today: MrPerformanceResponse }) {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  const db = await temp.driver.open("home-kpi.db");
  await runMigrations(db);
  const calls: { period: string; month: string; compare: boolean }[] = [];
  const endpoints = {
    getMyPerformance: async (query: { period: "month" | "today"; month: string }) => {
      calls.push({ ...query, compare: true });
      return query.period === "month" ? responses.month : responses.today;
    },
    getMyPerformanceUncompared: async (query: { period: "month" | "today"; month: string }) => {
      calls.push({ ...query, compare: false });
      const body = query.period === "month" ? responses.month : responses.today;
      return { ...body, comparison: null };
    },
  } as unknown as HomeDataDeps["endpoints"];
  return { homeData: createHomeData({ getDb: async () => db, endpoints, now: () => NOW }), calls };
}

describe("Home Month Visits matches My Performance", () => {
  it("3 doctors met + 2 chemists met reads 5 on Home, the same numbers the Performance scorecard shows", async () => {
    const month = performance("month", 3, 2);
    const { homeData, calls } = await homeDataWith({ month, today: performance("today", 0, 0) });

    const loaded = await homeData.loadMrKpi(USER_ID);
    const kpi = resolveMrKpi(loaded.data, TODAY);
    const homeMonthVisits = mergeMonthVisits(kpi.mtdVisits, kpi.todayDone, 0);

    const { hero } = buildPerformanceView(month);
    assert.ok(hero.kind === "month-actuals");
    const shown = (icon: "doctors" | "chemists") => Number(hero.stats.find((stat) => stat.icon === icon)?.value);
    assert.equal(shown("doctors"), 3);
    assert.equal(shown("chemists"), 2);
    assert.equal(homeMonthVisits, shown("doctors") + shown("chemists"));
    assert.deepEqual(calls, [
      { period: "month", month: "2026-12", compare: false },
      { period: "today", month: "2026-12", compare: false },
    ]);
  });

  it("serves the same count from the encrypted cache when offline", async () => {
    const { homeData } = await homeDataWith({ month: performance("month", 3, 2), today: performance("today", 1, 1) });
    await homeData.loadMrKpi(USER_ID);

    const cached = await homeData.peek(USER_ID, "MR_KPI");
    assert.deepEqual(cached?.data, { ist_date: TODAY, today_met_visits: 2, month_met_visits: 5 });
  });

  it("adds a met visit still waiting in the outbox exactly once", () => {
    const kpi = resolveMrKpi(buildMrKpiSnapshot(performance("month", 3, 2), performance("today", 1, 1), TODAY), TODAY);
    // Today: 2 met visits synced, a 3rd recorded on the phone and not uploaded yet.
    assert.equal(mergeMonthVisits(kpi.mtdVisits, kpi.todayDone, 3), 6);
    // After the outbox flushes and the KPI refreshes, the server count already includes it.
    const synced = resolveMrKpi(buildMrKpiSnapshot(performance("month", 4, 2), performance("today", 2, 1), TODAY), TODAY);
    assert.equal(mergeMonthVisits(synced.mtdVisits, synced.todayDone, 3), 6);
  });

  it("counts doctors and chemists together", () => {
    assert.equal(metVisitCount(performance("month", 3, 2)), 5);
    assert.equal(metVisitCount(performance("today", 0, 0)), 0);
  });
});
