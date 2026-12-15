import "./support/quiet.ts";
import {
  ROUTE_AUTO_CLOSE_CRON_UTC,
  ROUTE_AUTO_CLOSE_HOUR_IST,
  ROUTE_AUTO_CLOSE_MINUTE_IST,
  istDateOf,
  nextRouteAutoCloseAt,
  routeAutoCloseMs,
  routeWeekStart,
  shouldAutoCloseRoute,
} from "@dravya/shared";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import type { DbClient } from "../src/db/types.ts";
import {
  closeStaleOpenRoutes,
  routeAutoCloseSchedulerEnabled,
  startRouteAutoCloseScheduler,
  type RouteAutoCloseLog,
} from "../src/services/route-auto-close.ts";
import { createFieldHarness, type Harness } from "./support/field-harness.ts";

const silent: RouteAutoCloseLog = { info() {}, error() {} };
const at = (iso: string) => new Date(iso);

describe("23:30 IST route auto-close", () => {
  it("keeps the shared cutoff, the UTC cron, and the migration schedule on the same instant", () => {
    assert.equal(ROUTE_AUTO_CLOSE_HOUR_IST, 23);
    assert.equal(ROUTE_AUTO_CLOSE_MINUTE_IST, 30);
    assert.equal(ROUTE_AUTO_CLOSE_CRON_UTC, "0 18 * * *");
    assert.equal(new Date(routeAutoCloseMs("2026-12-15")).toISOString(), "2026-12-15T18:00:00.000Z");
    const historical = readFileSync(new URL("../drizzle/0004_eod_cron_schedules.sql", import.meta.url), "utf8");
    assert.ok(historical.includes("CREATE FUNCTION app_private.auto_close_eod_routes()"));
    assert.ok(historical.includes("'30 16 * * *'"));
    const sql = readFileSync(new URL("../drizzle/0022_route_auto_close_2330_ist.sql", import.meta.url), "utf8");
    assert.ok(sql.includes(`'${ROUTE_AUTO_CLOSE_CRON_UTC}'`));
    assert.ok(sql.includes("time '23:30'"));
    assert.ok(sql.includes("11:30 PM IST"));
    assert.equal(sql.includes("'30 16 * * *'"), false);
  });

  it("leaves today's route open at 23:29 IST and closes it at 23:30 IST; yesterday is always due", () => {
    const today = "2026-12-16";
    const yesterday = "2026-12-15";
    const before = at("2026-12-16T23:29:00+05:30");
    const cutoff = at("2026-12-16T23:30:00+05:30");
    assert.equal(istDateOf(before), today);
    assert.equal(shouldAutoCloseRoute(today, before), false);
    assert.equal(shouldAutoCloseRoute(today, cutoff), true);
    assert.equal(shouldAutoCloseRoute(yesterday, before), true);
    assert.equal(shouldAutoCloseRoute("2026-12-17", cutoff), false);
    assert.equal(nextRouteAutoCloseAt(before).toISOString(), "2026-12-16T18:00:00.000Z");
    assert.equal(nextRouteAutoCloseAt(cutoff).toISOString(), "2026-12-17T18:00:00.000Z");
  });

  it("is enabled outside tests and disabled when NODE_ENV is test", () => {
    assert.equal(routeAutoCloseSchedulerEnabled("development"), true);
    assert.equal(routeAutoCloseSchedulerEnabled("production"), true);
    assert.equal(routeAutoCloseSchedulerEnabled(undefined), true);
    assert.equal(routeAutoCloseSchedulerEnabled("test"), false);
  });

  it("runs one startup sweep and arms the next 23:30 IST, then stop() clears that timer", async () => {
    let scheduled = 0;
    let cleared = 0;
    let sweeps = 0;
    let handle: unknown;
    const scheduler = startRouteAutoCloseScheduler({
      nodeEnv: "development",
      now: () => at("2026-12-15T23:29:00+05:30"),
      closeStale: async (now) => {
        sweeps += 1;
        assert.equal(now.toISOString(), "2026-12-15T17:59:00.000Z");
        return 0;
      },
      logger: silent,
      schedule: (_run, delayMs) => {
        scheduled += 1;
        assert.equal(delayMs, 60_000);
        handle = { delayMs };
        return handle;
      },
      cancel: (timer) => {
        cleared += 1;
        assert.equal(timer, handle);
      },
    });
    await scheduler.ready;
    assert.equal(sweeps, 1);
    assert.equal(scheduled, 1);
    scheduler.stop();
    scheduler.stop();
    assert.equal(cleared, 1);
  });

  it("does not sweep or arm a timer when NODE_ENV is test", async () => {
    let scheduled = 0;
    const scheduler = startRouteAutoCloseScheduler({
      nodeEnv: "test",
      closeStale: async () => {
        throw new Error("tests do not sweep");
      },
      logger: silent,
      schedule: () => {
        scheduled += 1;
        return 1;
      },
    });
    await scheduler.ready;
    scheduler.stop();
    assert.equal(scheduled, 0);
  });
});

describe("startup catch-up sweep against Postgres", () => {
  let h: Harness;

  before(async () => {
    h = await createFieldHarness();
  });
  after(async () => {
    await h.close();
  });

  const client = (): DbClient => ({
    async query(text, params) {
      const rows = await h.owner(text, params ? [...params] : []);
      return { rows: rows as never[], rowCount: rows.length };
    },
    release() {},
  });

  it("closes yesterday at 23:29 IST and leaves today's active route open until 23:30 IST", async () => {
    const mr2Today = h.route.MR2_TODAY;
    const mr4Today = h.route.MR4_TODAY;
    assert.ok(mr2Today && mr4Today);
    const yesterday = new Date(Date.parse(`${h.today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const before = new Date(`${h.today}T23:29:00+05:30`);
    const cutoff = new Date(`${h.today}T23:30:00+05:30`);

    h.ok(await h.call("MR2", "POST", `/api/routes/${mr2Today}/start`, {}));
    const [startedYesterday] = await h.owner<{ id: string }>(
      `INSERT INTO public.route_plans
         (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, is_joint_visit_day, route_started_at)
       VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(), false, $5::timestamptz)
       RETURNING id`,
      [h.uid("MR4"), h.uid("ASM1"), yesterday, routeWeekStart(yesterday), `${yesterday}T02:00:00+05:30`],
    );
    const [neverStarted] = await h.owner<{ id: string }>(
      `INSERT INTO public.route_plans
         (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, is_joint_visit_day)
       VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(), false)
       RETURNING id`,
      [h.uid("MR1"), h.uid("ASM1"), yesterday, routeWeekStart(yesterday)],
    );

    const planOf = async (id: string) =>
      (await h.owner<{ route_ended_at: Date | null; eod_note: string | null }>(
        "SELECT route_ended_at, eod_note FROM public.route_plans WHERE id = $1",
        [id],
      ))[0]!;

    const closedYesterday = await h.sessions.withAdminSession((db) => closeStaleOpenRoutes(db, before));
    assert.equal(closedYesterday, 1);
    const yesterdayPlan = await planOf(startedYesterday!.id);
    assert.ok(yesterdayPlan.route_ended_at);
    assert.equal(yesterdayPlan.eod_note, null);
    assert.equal((await planOf(mr2Today)).route_ended_at, null, "23:29 IST leaves today's route open");
    assert.equal((await planOf(neverStarted!.id)).route_ended_at, null, "a route that was never started stays open");

    const targetId = await h.targetOf("MR2_TODAY", "Do2");
    const targetStatus = async () =>
      (await h.owner<{ s: string }>("SELECT status::text AS s FROM public.route_stop_targets WHERE id = $1", [targetId]))[0]!.s;
    assert.equal(await targetStatus(), "PLANNED");

    const closedToday = await h.sessions.withAdminSession((db) => closeStaleOpenRoutes(db, cutoff));
    assert.equal(closedToday, 1);
    const todayPlan = await planOf(mr2Today);
    assert.ok(todayPlan.route_ended_at);
    assert.equal(todayPlan.eod_note, null);
    assert.equal(await targetStatus(), "EOD_AUTO_DIVERT");
    assert.equal((await planOf(mr4Today)).route_ended_at, null, "today's route that was never started stays open");
    assert.equal((await planOf(neverStarted!.id)).route_ended_at, null);

    const endedAt = todayPlan.route_ended_at.getTime();
    assert.equal(await h.sessions.withAdminSession((db) => closeStaleOpenRoutes(db, cutoff)), 0);
    assert.equal((await planOf(mr2Today)).route_ended_at?.getTime(), endedAt);

    // The owner connection can call the helper too; the sweep above is what app_admin runs on startup.
    assert.equal(await closeStaleOpenRoutes(client(), cutoff), 0);
  });
});
