import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getUserVersion, MIGRATIONS, runMigrations } from "../src/storage/database";
import { readPerformanceCache, readPlannerCache, writePerformanceCache, writePlannerCache } from "../src/storage/insight-cache";
import {
  deletePlannerEvent,
  insertPlannerEvent,
  listPlannerEventsByDate,
  normalizePlannerEventDraft,
  PLANNER_EVENT_CATEGORIES,
  updatePlannerEvent,
  type PlannerEventCategory,
} from "../src/storage/planner-events";
import { createTempSqliteDriver } from "./support/fakes";

const NOW = new Date("2026-12-15T04:00:00.000Z");
const USER = "00000000-0000-4000-8000-000000000710";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function openTemp(name: string) {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  const db = await temp.driver.open(name);
  await runMigrations(db);
  return db;
}

describe("planner personal events", () => {
  it("upgrades a v6 database in place and adds the planner tables", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("v6.db");
    for (let index = 0; index < 6; index += 1) await db.execAsync(MIGRATIONS[index] ?? "");
    await db.execAsync("PRAGMA user_version = 6");

    assert.equal(await runMigrations(db), 8);
    assert.equal(await getUserVersion(db), 8);
    const names = (await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'", [])).map((row) => row.name);
    for (const table of ["planner_personal_events", "planner_cache", "performance_cache"]) {
      assert.ok(names.includes(table), table);
    }
    const columns = await db.getAllAsync<{ name: string }>("PRAGMA table_info(planner_personal_events)", []);
    assert.ok(columns.some((column) => column.name === "category"));
  });

  it("adds, lists by date, edits, and deletes a reminder", async () => {
    const db = await openTemp("events.db");
    assert.equal(normalizePlannerEventDraft({ eventDate: "2026-12-15", title: "  ", eventTime: "9:30" }).ok, false);
    await assert.rejects(insertPlannerEvent(db, "evt-bad", { eventDate: "2026-12-15", title: "Call", eventTime: "24:00" }, NOW), /time/i);

    await insertPlannerEvent(
      db,
      "evt-late",
      { eventDate: "2026-12-15", title: "Stock check", eventTime: "16:00", note: "Ask about syrup" },
      NOW,
    );
    await insertPlannerEvent(
      db,
      "evt-early",
      {
        eventDate: "2026-12-15",
        title: "Clinic follow-up",
        eventTime: "09:30",
        linkedEntityType: "DOCTOR",
        linkedEntityId: "doc-1",
        linkedEntityName: "Dr. Field Gon20",
      },
      NOW,
    );
    await insertPlannerEvent(db, "evt-open", { eventDate: "2026-12-15", title: "Anytime note" }, NOW);
    await insertPlannerEvent(db, "evt-other", { eventDate: "2026-12-16", title: "Tomorrow" }, NOW);

    const day = await listPlannerEventsByDate(db, "2026-12-15");
    assert.deepEqual(
      day.map((event) => event.id),
      ["evt-early", "evt-late", "evt-open"],
    );
    assert.equal(day[0]?.linkedEntityName, "Dr. Field Gon20");
    assert.equal(day[0]?.category, "GENERAL");
    assert.equal(day[2]?.category, "GENERAL");
    assert.equal(day[1]?.note, "Ask about syrup");
    assert.equal((await listPlannerEventsByDate(db, "2026-12-16")).length, 1);

    const edited = await updatePlannerEvent(db, "evt-early", { eventDate: "2026-12-15", title: "Clinic follow-up moved", eventTime: "11:00" }, NOW);
    assert.equal(edited?.title, "Clinic follow-up moved");
    assert.equal(edited?.eventTime, "11:00");
    assert.equal(edited?.eventDate, "2026-12-15");
    assert.equal(edited?.linkedEntityId, null);

    assert.equal(await deletePlannerEvent(db, "evt-open"), true);
    assert.equal(await deletePlannerEvent(db, "evt-open"), false);
    assert.deepEqual(
      (await listPlannerEventsByDate(db, "2026-12-15")).map((event) => event.id),
      ["evt-early", "evt-late"],
    );
  });

  it("keeps the last planner and performance payloads and drops a payload that fails the contract", async () => {
    const db = await openTemp("cache.db");
    const planner = { from: "2026-12-14", to: "2026-12-20", routes: [] };
    await writePlannerCache(db, USER, planner, NOW);
    assert.deepEqual(await readPlannerCache(db, USER, "2026-12-14", "2026-12-20"), planner);
    assert.equal(await readPlannerCache(db, USER, "2026-12-01", "2026-12-07"), null);

    const scorecard = {
      period: "month" as const,
      monthYear: "2026-12",
      target: null,
      metrics: {
        doctorsMet: 2,
        doctorsPlanned: 4,
        chemistsMet: 1,
        chemistsPlanned: 2,
        coreDoctorsMet: 1,
        coreDoctorsTotal: 2,
        totalPob: 8000,
        activeFieldDays: 1,
        avgDoctorCallsPerDay: 2,
        samplesDistributed: 10,
      },
      territoryBreakdown: [],
      comparison: {
        previousMonthYear: "2026-11",
        previousPob: 0,
        previousDoctorsMet: 0,
        previousChemistsMet: 0,
        pobDeltaPercent: null,
        doctorsDeltaPercent: null,
        trend: "NO_BASELINE" as const,
      },
    };
    await writePerformanceCache(db, USER, scorecard, NOW);
    assert.equal((await readPerformanceCache(db, USER, "month", "2026-12"))?.metrics.totalPob, 8000);
    await db.runAsync("UPDATE performance_cache SET payload_json = ? WHERE user_id = ?", [JSON.stringify({ period: "month" }), USER]);
    assert.equal(await readPerformanceCache(db, USER, "month", "2026-12"), null);
  });

  it("backfills GENERAL on reminders saved before the category column", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("v7.db");
    for (let index = 0; index < 7; index += 1) await db.execAsync(MIGRATIONS[index] ?? "");
    await db.execAsync("PRAGMA user_version = 7");
    await db.runAsync(
      `INSERT INTO planner_personal_events (id, event_date, title, event_time, linked_entity_type, linked_entity_id, linked_entity_name, note, created_at, updated_at)
       VALUES ('evt-old', '2026-12-15', 'Existing', NULL, NULL, NULL, NULL, NULL, ?, ?)`,
      [NOW.toISOString(), NOW.toISOString()],
    );

    assert.equal(await runMigrations(db), 8);
    const kept = await db.getFirstAsync<{ category: string }>("SELECT category FROM planner_personal_events WHERE id = 'evt-old'", []);
    assert.equal(kept?.category, "GENERAL");
    assert.equal((await listPlannerEventsByDate(db, "2026-12-15"))[0]?.category, "GENERAL");
  });

  it("stores every reminder category and rejects a past IST date", async () => {
    const db = await openTemp("category.db");
    assert.equal(normalizePlannerEventDraft({ eventDate: "2026-12-16", title: "X", category: "HOLIDAY" as PlannerEventCategory }).ok, false);
    const open = normalizePlannerEventDraft({ eventDate: "2026-12-16", title: "X" });
    assert.equal(open.ok && open.value.category, "GENERAL");

    for (const category of PLANNER_EVENT_CATEGORIES) {
      await insertPlannerEvent(db, `evt-${category}`, { eventDate: "2026-12-20", title: category, eventTime: "09:30", category }, NOW);
    }
    assert.deepEqual(
      (await listPlannerEventsByDate(db, "2026-12-20")).map((event) => event.category).sort(),
      [...PLANNER_EVENT_CATEGORIES].sort(),
    );

    const moved = await updatePlannerEvent(
      db,
      "evt-ASM_MEETING",
      { eventDate: "2026-12-20", title: "ASM_MEETING", eventTime: "14:00", category: "SAMPLE_DROP" },
      NOW,
    );
    assert.equal(moved?.category, "SAMPLE_DROP");
    assert.equal(moved?.eventTime, "14:00");

    await assert.rejects(insertPlannerEvent(db, "evt-past", { eventDate: "2026-12-14", title: "Too late", category: "GENERAL" }, NOW), /view only/i);
    assert.equal((await listPlannerEventsByDate(db, "2026-12-14")).length, 0);

    await insertPlannerEvent(db, "evt-today", { eventDate: "2026-12-15", title: "Today", category: "CHEMIST_VISIT" }, NOW);
    await assert.rejects(
      updatePlannerEvent(db, "evt-today", { eventDate: "2026-12-14", title: "Renamed", category: "CHEMIST_VISIT" }, NOW),
      /view only/i,
    );
    await assert.rejects(
      updatePlannerEvent(
        db,
        "evt-today",
        { eventDate: "2026-12-15", title: "Renamed", category: "CHEMIST_VISIT" },
        new Date("2026-12-16T04:00:00.000Z"),
      ),
      /view only/i,
    );
    assert.equal((await listPlannerEventsByDate(db, "2026-12-15"))[0]?.title, "Today");

    await assert.rejects(
      db.runAsync(
        `INSERT INTO planner_personal_events (id, event_date, title, event_time, category, linked_entity_type, linked_entity_id, linked_entity_name, note, created_at, updated_at)
         VALUES ('evt-bad-cat', '2026-12-16', 'Nope', NULL, 'HOLIDAY', NULL, NULL, NULL, NULL, ?, ?)`,
        [NOW.toISOString(), NOW.toISOString()],
      ),
      /not allowed/i,
    );
  });
});
