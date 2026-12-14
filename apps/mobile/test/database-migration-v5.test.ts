import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getUserVersion, MIGRATIONS, runMigrations } from "../src/storage/database";
import { enqueueOutboxItem } from "../src/storage/outbox";
import { createTempSqliteDriver, newUuid, outboxFixture } from "./support/fakes";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function openTemp(name: string) {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  return temp.driver.open(name);
}

describe("SQLCipher migration v5 (visit drafts, catalog, launch surveys, doctor meta)", () => {
  it("upgrades a v4 database in place and keeps queued outbox rows", async () => {
    const db = await openTemp("v4.db");
    for (let index = 0; index < 4; index += 1) await db.execAsync(MIGRATIONS[index] ?? "");
    await db.execAsync("PRAGMA user_version = 4");
    await enqueueOutboxItem(db, outboxFixture(1), { newUuid, now: () => new Date("2026-12-14T05:00:00.000Z") });

    assert.equal(await runMigrations(db), MIGRATIONS.length);
    assert.equal(await getUserVersion(db), MIGRATIONS.length);
    assert.equal(MIGRATIONS.length, 5);

    const objects = await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name", []);
    const names = objects.map((row) => row.name);
    for (const table of ["doctor_execution_meta", "product_catalog", "launch_surveys", "visit_form_drafts"]) {
      assert.ok(names.includes(table), table);
    }
    assert.equal((await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM local_outbox_queue", []))?.n, 1);
    await assert.rejects(db.runAsync("DELETE FROM local_outbox_queue", []), /append-only/);
  });

  it("rejects a draft entity type other than DOCTOR or CHEMIST", async () => {
    const db = await openTemp("draft-check.db");
    await runMigrations(db);
    await assert.rejects(
      db.runAsync(
        `INSERT INTO visit_form_drafts (route_plan_id, entity_id, entity_type, form_opened_at, draft_json, updated_at)
         VALUES ('route', 'entity', 'VISIT', 't', '{}', 't')`,
        [],
      ),
      /CHECK constraint/i,
    );
  });
});
