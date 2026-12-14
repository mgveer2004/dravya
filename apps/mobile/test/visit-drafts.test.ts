import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { runMigrations } from "../src/storage/database";
import { deleteVisitDraft, loadOrStartVisitDraft, saveVisitDraft } from "../src/storage/visit-drafts";
import { createTempSqliteDriver } from "./support/fakes";

const ROUTE_ID = "00000000-0000-4000-8000-000000000201";
const ENTITY_ID = "00000000-0000-4000-8000-000000000202";
const OPENED = "2026-12-14T04:00:00.000Z";
const SAVED = "2026-12-14T04:05:00.000Z";
const REOPENED = "2026-12-14T04:20:00.000Z";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function openDb() {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  const db = await temp.driver.open("drafts.db");
  await runMigrations(db);
  return db;
}

describe("visit form drafts", () => {
  it("keeps the original form_opened_at across save and reopen", async () => {
    const db = await openDb();
    const started = await loadOrStartVisitDraft(db, {
      routePlanId: ROUTE_ID,
      entityId: ENTITY_ID,
      entityType: "DOCTOR",
      nowIso: OPENED,
    });
    assert.equal(started.formOpenedAt, OPENED);
    assert.equal(started.draftJson, "{}");

    await saveVisitDraft(db, { routePlanId: ROUTE_ID, entityId: ENTITY_ID, draftJson: '{"visitStage":1}', nowIso: SAVED });
    const reopened = await loadOrStartVisitDraft(db, {
      routePlanId: ROUTE_ID,
      entityId: ENTITY_ID,
      entityType: "DOCTOR",
      nowIso: REOPENED,
    });

    assert.equal(reopened.formOpenedAt, OPENED);
    assert.equal(reopened.draftJson, '{"visitStage":1}');
    assert.equal(reopened.updatedAt, SAVED);
    assert.equal(reopened.entityType, "DOCTOR");

    const rows = await db.getAllAsync<{ n: number }>("SELECT COUNT(*) AS n FROM visit_form_drafts", []);
    assert.equal(rows[0]?.n, 1);
  });

  it("deleteVisitDraft removes the row so the next open starts a new clock", async () => {
    const db = await openDb();
    await loadOrStartVisitDraft(db, { routePlanId: ROUTE_ID, entityId: ENTITY_ID, entityType: "CHEMIST", nowIso: OPENED });
    await deleteVisitDraft(db, { routePlanId: ROUTE_ID, entityId: ENTITY_ID });
    await deleteVisitDraft(db, { routePlanId: ROUTE_ID, entityId: ENTITY_ID });

    const again = await loadOrStartVisitDraft(db, {
      routePlanId: ROUTE_ID,
      entityId: ENTITY_ID,
      entityType: "CHEMIST",
      nowIso: REOPENED,
    });
    assert.equal(again.formOpenedAt, REOPENED);
    assert.equal(again.entityType, "CHEMIST");
  });
});
