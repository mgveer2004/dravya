import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { z } from "zod";
import type { ApiClient } from "../src/api/client";
import { createEndpoints } from "../src/api/endpoints";
import { AsmHomeSourceSchema } from "../src/api/read-models";
import { runMigrations } from "../src/storage/database";
import { loadSnapshot } from "../src/storage/home-cache";
import type { SqlDatabase } from "../src/storage/sql";
import { createHomeData } from "../src/sync/home-data";
import { createTempSqliteDriver } from "./support/fakes";
import { asmSource, TODAY, USER_ID, uuid } from "./support/home-fixtures";

const NOW = new Date("2026-12-07T05:00:00.000Z"); // 10:30 AM IST
const MONTH_START = "2026-12-01";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function openDb(): Promise<SqlDatabase> {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  const db = await temp.driver.open("asm-home-team-summary.db");
  await runMigrations(db);
  return db;
}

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
const MR_A = uuid();
const MR_B = uuid();

/** Team-summary bodies as the Step 5.1C server sends them: today (two MRs) and month to date (one MR row, whole-team totals). */
function teamSummary(path: string): unknown {
  if (path.includes("limit=1&") || path.endsWith("limit=1")) {
    return {
      from: MONTH_START,
      to: TODAY,
      totals: { kpi: kpi({ planned: 120, completed: 90, did_not_meet: 10 }), chemists, doctors_met: 60, chemists_met: 30, pob_total_inr: 4_250_000, pob_orders_count: 41 },
      asms: [{ asm: { id: USER_ID, full_name: "Ravi ASM", employee_code: null }, mr_count: 2, kpi: kpi({ completed: 90 }), chemists, doctors_met: 60, chemists_met: 30 }],
      mrs: [{ mr: { id: MR_A, full_name: "Asha Rao", employee_code: "MR-001" }, asm_id: USER_ID, assigned_area_count: 1, kpi: kpi(), chemists }],
      next_cursor: MR_A,
    };
  }
  return {
    from: TODAY,
    to: TODAY,
    totals: { kpi: kpi({ planned: 9, completed: 5 }), chemists, doctors_met: 3, chemists_met: 2, pob_total_inr: 6500, pob_orders_count: 2, future_total: 1 },
    asms: [{ asm: { id: USER_ID, full_name: "Ravi ASM", employee_code: null }, mr_count: 2, kpi: kpi({ planned: 9, completed: 5 }), chemists }],
    mrs: [
      {
        mr: { id: MR_A, full_name: "Asha Rao", employee_code: "MR-001" },
        asm_id: USER_ID,
        assigned_area_count: 1,
        kpi: kpi({ planned: 6, completed: 5 }),
        chemists,
        doctors_met: 3,
        chemists_met: 2,
        pob_total_inr: 6500,
        pob_orders_count: 2,
        last_active_at: "2026-12-07T04:45:00.000Z",
        future_mr_stat: 7,
      },
      {
        mr: { id: MR_B, full_name: "Bharat Shah", employee_code: "MR-002" },
        asm_id: USER_ID,
        assigned_area_count: 0,
        kpi: kpi({ planned: 3 }),
        chemists,
        doctors_met: 0,
        chemists_met: 0,
        pob_total_inr: 0,
        pob_orders_count: 0,
        last_active_at: null,
      },
    ],
    next_cursor: null,
  };
}

function respond(path: string): unknown {
  if (path.startsWith("/api/reports/team-summary")) return teamSummary(path);
  if (path.startsWith("/api/routes")) return { from: TODAY, to: TODAY, items: [], next_cursor: null };
  if (path.startsWith("/api/approvals") || path.startsWith("/api/link-requests") || path.startsWith("/api/my-planner")) return { items: [], next_cursor: null };
  if (path.startsWith("/api/joint-visits") || path.startsWith("/api/alerts")) return { items: [], nextCursor: null };
  throw new Error(`unexpected request ${path}`);
}

async function loadAsmHomeWith(db: SqlDatabase) {
  const paths: string[] = [];
  const request = (async (path: string, options: { schema: z.ZodType }) => {
    paths.push(path);
    return options.schema.parse(respond(path));
  }) as ApiClient["request"];
  const homeData = createHomeData({ getDb: async () => db, endpoints: createEndpoints({ request }), now: () => NOW });
  return { loaded: await homeData.loadAsmHome(USER_ID), homeData, paths };
}

describe("ASM Home snapshot: additive team-summary fields", () => {
  it("an ASM_HOME snapshot cached before the new fields existed still loads from the encrypted cache", async () => {
    const db = await openDb();
    const legacy = asmSource();
    assert.ok(!("pob_total_inr" in legacy.team_mtd) && !("last_active_at" in legacy.team_today.mrs[0]!));
    await db.runAsync("INSERT INTO cached_home_snapshots (user_id, snapshot_type, fetched_at, payload_json) VALUES (?, ?, ?, ?)", [
      USER_ID,
      "ASM_HOME",
      NOW.toISOString(),
      JSON.stringify(legacy),
    ]);

    const cached = await loadSnapshot(db, USER_ID, "ASM_HOME");
    assert.ok(cached, "the old snapshot is not discarded as a cache miss");
    assert.deepEqual(cached.data, legacy);
    assert.equal(cached.data.team_mtd.pob_total_inr, undefined);
    assert.equal(cached.data.team_today.mrs[0]?.doctors_met, undefined);
  });

  it("loadAsmHome maps POB, met mix and last_active_at for today and MTD, keeping the MTD request at limit=1", async () => {
    const db = await openDb();
    const { loaded, paths } = await loadAsmHomeWith(db);

    const teamCalls = paths.filter((path) => path.startsWith("/api/reports/team-summary"));
    assert.deepEqual(teamCalls.sort(), [
      `/api/reports/team-summary?from=${MONTH_START}&to=${TODAY}&limit=1`,
      `/api/reports/team-summary?from=${TODAY}&to=${TODAY}&limit=100`,
    ]);

    const { team_today: today, team_mtd: mtd } = loaded.data;
    assert.deepEqual(
      { doctors_met: today.doctors_met, chemists_met: today.chemists_met, pob_total_inr: today.pob_total_inr, pob_orders_count: today.pob_orders_count },
      { doctors_met: 3, chemists_met: 2, pob_total_inr: 6500, pob_orders_count: 2 },
    );
    const [asha, bharat] = today.mrs;
    assert.deepEqual(
      [asha?.doctors_met, asha?.chemists_met, asha?.pob_total_inr, asha?.pob_orders_count, asha?.last_active_at],
      [3, 2, 6500, 2, "2026-12-07T04:45:00.000Z"],
    );
    assert.deepEqual([bharat?.pob_total_inr, bharat?.pob_orders_count, bharat?.last_active_at], [0, 0, null]);
    assert.ok(!("future_mr_stat" in (asha ?? {})), "unknown server keys never reach the cache");

    assert.deepEqual(mtd, { planned: 120, completed: 90, did_not_meet: 10, doctors_met: 60, chemists_met: 30, pob_total_inr: 4_250_000, pob_orders_count: 41 });

    // The saved snapshot round-trips through the encrypted cache with the new fields intact.
    const cached = await loadSnapshot(db, USER_ID, "ASM_HOME");
    assert.deepEqual(cached?.data, AsmHomeSourceSchema.parse(JSON.parse(JSON.stringify(loaded.data))));
    assert.equal(cached?.data.team_mtd.pob_total_inr, 4_250_000);
  });

  it("a server that does not send the new fields leaves them absent (never a fabricated 0)", async () => {
    const db = await openDb();
    const legacyDay = teamSummary("today") as { totals: Record<string, unknown>; mrs: Record<string, unknown>[] };
    const stripped = {
      ...legacyDay,
      totals: { kpi: legacyDay.totals.kpi, chemists: legacyDay.totals.chemists },
      mrs: legacyDay.mrs.map(({ mr, asm_id, assigned_area_count, kpi: k }) => ({ mr, asm_id, assigned_area_count, kpi: k, chemists })),
    };
    const request = (async (path: string, options: { schema: z.ZodType }) =>
      options.schema.parse(path.startsWith("/api/reports/team-summary") ? stripped : respond(path))) as ApiClient["request"];
    const homeData = createHomeData({ getDb: async () => db, endpoints: createEndpoints({ request }), now: () => NOW });
    const { data } = await homeData.loadAsmHome(USER_ID);

    assert.equal(data.team_today.pob_total_inr, undefined);
    assert.equal(data.team_mtd.doctors_met, undefined);
    assert.equal(data.team_today.mrs[0]?.last_active_at, undefined);
    assert.equal(data.team_today.completed, 5);
  });
});
