import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createDatabaseManager, DATABASE_NAME, getUserVersion, MIGRATIONS, runMigrations } from "../src/storage/database";
import { loadMorningPrefetch, loadSnapshot, saveMorningPrefetch, saveSnapshot } from "../src/storage/home-cache";
import { enqueueOutboxItem } from "../src/storage/outbox";
import { createSecureVault } from "../src/storage/secure-vault";
import { createMemorySecureStore, createTempSqliteDriver, newUuid, nodeRandomBytes, outboxFixture } from "./support/fakes";
import { detail, payload, plan, stop, target, TODAY, USER_ID } from "./support/home-fixtures";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const tableNames = async (db: Awaited<ReturnType<ReturnType<typeof createTempSqliteDriver>["driver"]["open"]>>) =>
  (await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name", [])).map((r) => r.name);

describe("SQLCipher migration v2 (cached_morning_prefetch, cached_home_snapshots)", () => {
  it("upgrades a Step 4.1 (user_version 1) database in place and keeps the outbox rows and triggers", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("legacy.db");

    // Exactly what Step 4.1 shipped.
    await db.execAsync(MIGRATIONS[0] ?? "");
    await db.execAsync("PRAGMA user_version = 1");
    await enqueueOutboxItem(db, outboxFixture(2), { newUuid, now: () => new Date("2026-12-07T05:00:00.000Z") });

    assert.equal(await getUserVersion(db), 1);
    assert.equal(await runMigrations(db), MIGRATIONS.length);
    assert.equal(await getUserVersion(db), MIGRATIONS.length);

    const tables = await tableNames(db);
    assert.ok(tables.includes("cached_morning_prefetch"));
    assert.ok(tables.includes("cached_home_snapshots"));
    assert.ok(tables.includes("local_outbox_queue"));

    const rows = await db.getAllAsync<{ n: number }>("SELECT COUNT(*) AS n FROM local_outbox_queue", []);
    assert.equal(rows[0]?.n, 1);
    // The append-only guarantee from v1 still holds.
    await assert.rejects(db.runAsync("DELETE FROM local_outbox_queue", []), /append-only/);
  });

  it("is idempotent: re-running migrations changes nothing and never drops cached rows", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("idempotent.db");

    assert.equal(await runMigrations(db), MIGRATIONS.length);
    await saveSnapshot(db, USER_ID, "MR_KPI", { ist_date: TODAY, today_met_visits: 2, month_met_visits: 40 });

    assert.equal(await runMigrations(db), MIGRATIONS.length);
    assert.equal(await runMigrations(db), MIGRATIONS.length);
    assert.equal((await loadSnapshot(db, USER_ID, "MR_KPI"))?.data.month_met_visits, 40);
  });

  it("refuses to open a database written by a newer app", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("future.db");
    await db.execAsync(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    await assert.rejects(runMigrations(db), /newer than this app/);
  });

  it("constrains snapshot types and keys rows by (user, type) / (user, ist_date)", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("constraints.db");
    await runMigrations(db);

    await assert.rejects(
      db.runAsync("INSERT INTO cached_home_snapshots (user_id, snapshot_type, fetched_at, payload_json) VALUES (?, 'BOGUS', ?, '{}')", [USER_ID, "x"]),
      /CHECK constraint/i,
    );
    for (const type of ["MR_KPI", "ASM_HOME", "NOTIFICATIONS", "TERRITORY"]) {
      await db.runAsync("INSERT INTO cached_home_snapshots (user_id, snapshot_type, fetched_at, payload_json) VALUES (?, ?, ?, '{}')", [USER_ID, type, "t"]);
    }
    await assert.rejects(
      db.runAsync("INSERT INTO cached_home_snapshots (user_id, snapshot_type, fetched_at, payload_json) VALUES (?, 'MR_KPI', ?, '{}')", [USER_ID, "t"]),
      /UNIQUE|PRIMARY KEY/i,
    );
  });

  it("overwrites today's bundle atomically, prunes older days, and never serves another day", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("prefetch.db");
    await runMigrations(db);

    const yesterday = payload([], { ist_date: "2026-12-06" });
    await saveMorningPrefetch(db, USER_ID, yesterday, new Date("2026-12-06T04:00:00.000Z"));
    const stops = [stop(1, [target()])];
    const first = payload([plan(stops)]);
    await saveMorningPrefetch(db, USER_ID, first, new Date("2026-12-07T03:00:00.000Z"));
    await saveMorningPrefetch(db, USER_ID, { ...first, entity_details: { x: detail() } }, new Date("2026-12-07T04:00:00.000Z"));

    const rows = await db.getAllAsync<{ ist_date: string }>("SELECT ist_date FROM cached_morning_prefetch", []);
    assert.deepEqual(rows.map((r) => r.ist_date), [TODAY]);
    const cached = await loadMorningPrefetch(db, USER_ID, TODAY);
    assert.equal(cached?.fetchedAt, "2026-12-07T04:00:00.000Z");
    assert.ok(cached?.payload.entity_details.x);
    assert.equal(await loadMorningPrefetch(db, USER_ID, "2026-12-06"), null);
    assert.equal(await loadMorningPrefetch(db, "someone-else", TODAY), null);
  });

  it("treats a corrupt cached row as a miss instead of throwing", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("corrupt.db");
    await runMigrations(db);
    await db.runAsync("INSERT INTO cached_morning_prefetch (user_id, ist_date, fetched_at, payload_json) VALUES (?, ?, ?, ?)", [USER_ID, TODAY, "t", "{not json"]);
    await db.runAsync("INSERT INTO cached_home_snapshots (user_id, snapshot_type, fetched_at, payload_json) VALUES (?, 'MR_KPI', ?, ?)", [USER_ID, "t", '{"ist_date":1}']);
    assert.equal(await loadMorningPrefetch(db, USER_ID, TODAY), null);
    assert.equal(await loadSnapshot(db, USER_ID, "MR_KPI"), null);
  });

  it("discards an MR_KPI snapshot cached from route-target counts, so a stale Month Visits never resurfaces", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("legacy-kpi.db");
    await runMigrations(db);
    const legacy = JSON.stringify({ ist_date: TODAY, today_planned: 5, today_completed: 0, mtd_visits: 0, mtd_did_not_meet: 0 });
    await db.runAsync("INSERT INTO cached_home_snapshots (user_id, snapshot_type, fetched_at, payload_json) VALUES (?, 'MR_KPI', ?, ?)", [USER_ID, "t", legacy]);
    assert.equal(await loadSnapshot(db, USER_ID, "MR_KPI"), null);
  });

  it("destroying the database removes the cache with the file (nothing survives a wipe)", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const { store } = createMemorySecureStore();
    const database = createDatabaseManager({ driver: temp.driver, vault: createSecureVault(store, nodeRandomBytes), requireSqlcipher: false });

    const db = await database.get();
    assert.equal(await getUserVersion(db), MIGRATIONS.length);
    await saveSnapshot(db, USER_ID, "MR_KPI", { ist_date: TODAY, today_met_visits: 1, month_met_visits: 1 });
    assert.ok(temp.fileExists(DATABASE_NAME));

    await database.destroy();
    assert.equal(temp.fileExists(DATABASE_NAME), false);
  });
});
