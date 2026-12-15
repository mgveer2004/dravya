import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getUserVersion, MIGRATIONS, runMigrations } from "../src/storage/database";
import { enqueueOutboxItem, markOutboxInFlight, markOutboxResult, requeueOutboxItems } from "../src/storage/outbox";
import { createTempSqliteDriver, newUuid, outboxFixture } from "./support/fakes";

const DOCTOR_ID = "00000000-0000-4000-8000-000000000601";
const PRODUCT_ID = "00000000-0000-4000-8000-000000000602";
const SURVEY_ID = "00000000-0000-4000-8000-000000000603";
const ROUTE_ID = "00000000-0000-4000-8000-000000000604";
const ENTITY_ID = "00000000-0000-4000-8000-000000000605";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function openTemp(name: string) {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  return temp.driver.open(name);
}

describe("SQLCipher migration v6 (FAILED outbox rows may return to PENDING)", () => {
  it("upgrades a v5 database in place and keeps every v5 table row", async () => {
    const db = await openTemp("v5.db");
    for (let index = 0; index < 5; index += 1) await db.execAsync(MIGRATIONS[index] ?? "");
    await db.execAsync("PRAGMA user_version = 5");

    await db.runAsync(
      `INSERT INTO doctor_execution_meta (doctor_id, completed_visit_stage, is_dispensing_doctor, has_whatsapp_number)
       VALUES (?, 4, 1, 0)`,
      [DOCTOR_ID],
    );
    await db.runAsync(
      `INSERT INTO product_catalog (id, name, category, default_competitors_json, is_active) VALUES (?, 'Cough Syrup', 'Respiratory', '[]', 1)`,
      [PRODUCT_ID],
    );
    await db.runAsync(
      `INSERT INTO launch_surveys
         (id, title, product_name, category_name, area_ids_json, starts_at, ends_at, completed_chemist_ids_json)
       VALUES (?, 'Launch', 'Cough Syrup', 'Respiratory', '[]', '2026-12-01T00:00:00.000Z', '2026-12-31T00:00:00.000Z', '[]')`,
      [SURVEY_ID],
    );
    await db.runAsync(
      `INSERT INTO visit_form_drafts (route_plan_id, entity_id, entity_type, form_opened_at, draft_json, updated_at)
       VALUES (?, ?, 'DOCTOR', '2026-12-14T04:00:00.000Z', '{"dirty":true}', '2026-12-14T04:01:00.000Z')`,
      [ROUTE_ID, ENTITY_ID],
    );

    const failed = await enqueueOutboxItem(db, outboxFixture(1), { newUuid, now: () => new Date("2026-12-14T05:00:00.000Z") });
    await markOutboxInFlight(db, [failed]);
    await markOutboxResult(db, [{ client_uuid: failed, status: "REJECTED", error_code: "ROUTE_NOT_STARTED", retryable: false }]);
    await assert.rejects(requeueOutboxItems(db, [failed]), /terminal/);
    const before = await db.getFirstAsync<{ payload_json: string; sync_status: string }>(
      "SELECT payload_json, sync_status FROM local_outbox_queue WHERE client_uuid = ?",
      [failed],
    );

    assert.equal(await runMigrations(db), MIGRATIONS.length);
    assert.equal(await getUserVersion(db), MIGRATIONS.length);

    const doctor = await db.getFirstAsync<{ completed_visit_stage: number; is_dispensing_doctor: number }>(
      "SELECT completed_visit_stage, is_dispensing_doctor FROM doctor_execution_meta WHERE doctor_id = ?",
      [DOCTOR_ID],
    );
    assert.equal(doctor?.completed_visit_stage, 4);
    assert.equal(doctor?.is_dispensing_doctor, 1);
    assert.equal((await db.getFirstAsync<{ name: string }>("SELECT name FROM product_catalog WHERE id = ?", [PRODUCT_ID]))?.name, "Cough Syrup");
    assert.equal((await db.getFirstAsync<{ title: string }>("SELECT title FROM launch_surveys WHERE id = ?", [SURVEY_ID]))?.title, "Launch");
    assert.equal(
      (await db.getFirstAsync<{ draft_json: string }>("SELECT draft_json FROM visit_form_drafts WHERE entity_id = ?", [ENTITY_ID]))?.draft_json,
      '{"dirty":true}',
    );

    const after = await db.getFirstAsync<{ payload_json: string; sync_status: string }>(
      "SELECT payload_json, sync_status FROM local_outbox_queue WHERE client_uuid = ?",
      [failed],
    );
    assert.equal(after?.payload_json, before?.payload_json);
    assert.equal(after?.sync_status, "FAILED");

    await requeueOutboxItems(db, [failed]);
    assert.equal(
      (await db.getFirstAsync<{ sync_status: string }>("SELECT sync_status FROM local_outbox_queue WHERE client_uuid = ?", [failed]))?.sync_status,
      "PENDING",
    );

    const synced = await enqueueOutboxItem(db, outboxFixture(2), { newUuid, now: () => new Date("2026-12-14T05:01:00.000Z") });
    await markOutboxInFlight(db, [synced]);
    await markOutboxResult(db, [{ client_uuid: synced, status: "ACCEPTED" }]);
    await assert.rejects(db.runAsync("UPDATE local_outbox_queue SET sync_status = 'PENDING' WHERE client_uuid = ?", [synced]), /terminal/);

    assert.equal(await runMigrations(db), MIGRATIONS.length);
    assert.equal((await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM doctor_execution_meta", []))?.n, 1);
    assert.equal((await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM local_outbox_queue", []))?.n, 2);
  });
});
