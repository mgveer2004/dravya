import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getUserVersion, MIGRATIONS, runMigrations } from "../src/storage/database";
import { loadDirectorySnapshot, saveDirectorySnapshot } from "../src/storage/directory-cache";
import { enqueueOutboxItem } from "../src/storage/outbox";
import { createTempSqliteDriver, newUuid, outboxFixture } from "./support/fakes";
import { USER_ID } from "./support/home-fixtures";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function openTemp(name: string) {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  return temp.driver.open(name);
}

describe("SQLCipher migration v3 (cached_directory_snapshots, entity outbox index)", () => {
  it("upgrades a v2 database in place, keeping queued outbox rows and the append-only triggers", async () => {
    const db = await openTemp("v2.db");
    await db.execAsync(MIGRATIONS[0] ?? "");
    await db.execAsync(MIGRATIONS[1] ?? "");
    await db.execAsync("PRAGMA user_version = 2");
    await enqueueOutboxItem(db, outboxFixture(1), { newUuid, now: () => new Date("2026-12-10T05:00:00.000Z") });

    assert.equal(await runMigrations(db), MIGRATIONS.length);
    assert.equal(await getUserVersion(db), MIGRATIONS.length);

    const objects = await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type IN ('table', 'index') ORDER BY name", []);
    const names = objects.map((row) => row.name);
    assert.ok(names.includes("cached_directory_snapshots"));
    assert.ok(names.includes("local_outbox_queue_event_type_idx"));
    assert.equal((await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM local_outbox_queue", []))?.n, 1);
    await assert.rejects(db.runAsync("DELETE FROM local_outbox_queue", []), /append-only/);
  });

  it("constrains entity_type and keys one row per (user, entity_type)", async () => {
    const db = await openTemp("constraints.db");
    await runMigrations(db);
    await assert.rejects(
      db.runAsync("INSERT INTO cached_directory_snapshots (user_id, entity_type, fetched_at, payload_json) VALUES (?, 'VISITS', 't', '[]')", [USER_ID]),
      /CHECK constraint/i,
    );
    await db.runAsync("INSERT INTO cached_directory_snapshots (user_id, entity_type, fetched_at, payload_json) VALUES (?, 'DOCTORS', 't', '[]')", [USER_ID]);
    await assert.rejects(
      db.runAsync("INSERT INTO cached_directory_snapshots (user_id, entity_type, fetched_at, payload_json) VALUES (?, 'DOCTORS', 't', '[]')", [USER_ID]),
      /UNIQUE|PRIMARY KEY/i,
    );
  });
});

describe("offline directory snapshot (duplicate checks and link pickers with zero signal)", () => {
  it("overwrites the last good lists per user and reports the older of the two fetch times", async () => {
    const db = await openTemp("snapshot.db");
    await runMigrations(db);
    assert.equal(await loadDirectorySnapshot(db, USER_ID), null);

    await saveDirectorySnapshot(db, USER_ID, { doctors: [], chemists: [] }, new Date("2026-12-10T04:00:00.000Z"));
    await saveDirectorySnapshot(db, USER_ID, { doctors: [], chemists: [] }, new Date("2026-12-11T04:00:00.000Z"));

    const rows = await db.getAllAsync<{ n: number }>("SELECT COUNT(*) AS n FROM cached_directory_snapshots", []);
    assert.equal(rows[0]?.n, 2);
    assert.deepEqual(await loadDirectorySnapshot(db, USER_ID), { doctors: [], chemists: [], fetchedAt: "2026-12-11T04:00:00.000Z" });
    assert.equal(await loadDirectorySnapshot(db, "someone-else"), null, "never serves another user's directory");
  });

  it("treats a corrupt or stale-shaped list as a miss instead of throwing", async () => {
    const db = await openTemp("corrupt.db");
    await runMigrations(db);
    await saveDirectorySnapshot(db, USER_ID, { doctors: [], chemists: [] });
    await db.runAsync("UPDATE cached_directory_snapshots SET payload_json = '{not json' WHERE entity_type = 'DOCTORS'", []);
    assert.equal(await loadDirectorySnapshot(db, USER_ID), null);
    await db.runAsync("UPDATE cached_directory_snapshots SET payload_json = '[{\"id\":1}]' WHERE entity_type = 'DOCTORS'", []);
    assert.equal(await loadDirectorySnapshot(db, USER_ID), null);
  });
});
