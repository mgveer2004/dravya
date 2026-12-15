import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Endpoints } from "../src/api/endpoints";
import { ApiError, NetworkError } from "../src/api/errors";
import type { MorningBundleResponse } from "../src/api/morning-bundle";
import { runMigrations } from "../src/storage/database";
import {
  advanceDoctorCompletedStage,
  getActiveLaunchSurveyForChemist,
  getCachedProducts,
  getDoctorExecutionMeta,
  saveVisitBundle,
} from "../src/storage/visit-bundle-cache";
import { createMorningPrefetch } from "../src/sync/morning-prefetch";
import { createTempSqliteDriver } from "./support/fakes";
import { detail } from "./support/home-fixtures";

const PRODUCT_ID = "00000000-0000-4000-8000-000000000501";
const OTHER_PRODUCT_ID = "00000000-0000-4000-8000-000000000502";
const SURVEY_ID = "00000000-0000-4000-8000-000000000503";
const DOCTOR_ID = "00000000-0000-4000-8000-000000000504";
const CHEMIST_A = "00000000-0000-4000-8000-000000000505";
const CHEMIST_B = "00000000-0000-4000-8000-000000000506";
const AREA_ID = "00000000-0000-4000-8000-000000000507";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-14T06:00:00.000Z");

const bundle = (completed: string[] = [CHEMIST_A], stage = 2): MorningBundleResponse => ({
  products: [{ id: PRODUCT_ID, name: "Cough Syrup", category: "Respiratory", defaultCompetitors: ["Dolo 650"] }],
  launchSurveys: [
    {
      id: SURVEY_ID,
      title: "Cough syrup launch",
      productName: "Cough Syrup",
      categoryName: "Respiratory",
      areaIds: [AREA_ID],
      startsAt: "2026-12-01T00:00:00.000Z",
      endsAt: "2026-12-31T00:00:00.000Z",
      completedChemistIds: completed,
    },
  ],
  doctors: { [DOCTOR_ID]: { completedVisitStage: stage, isDispensingDoctor: true, hasWhatsappNumber: false } },
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function openDb() {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  const db = await temp.driver.open("bundle.db");
  await runMigrations(db);
  return db;
}

describe("visit bundle cache", () => {
  it("reads products, the active survey, and doctor meta, and keeps offline survey completions", async () => {
    const db = await openDb();
    await saveVisitBundle(db, bundle());
    assert.equal((await getCachedProducts(db))[0]?.name, "Cough Syrup");
    assert.deepEqual((await getCachedProducts(db))[0]?.defaultCompetitors, ["Dolo 650"]);
    assert.equal((await getActiveLaunchSurveyForChemist(db, CHEMIST_B, AREA_ID, NOW))?.id, SURVEY_ID);
    assert.equal(await getActiveLaunchSurveyForChemist(db, CHEMIST_A, AREA_ID, NOW), null);
    assert.deepEqual(await getDoctorExecutionMeta(db, DOCTOR_ID), {
      completedVisitStage: 2,
      isDispensingDoctor: true,
      hasWhatsappNumber: false,
    });

    await advanceDoctorCompletedStage(db, DOCTOR_ID, 5);
    await saveVisitBundle(db, bundle([CHEMIST_A], 2));
    assert.equal((await getDoctorExecutionMeta(db, DOCTOR_ID))?.completedVisitStage, 2);
    assert.equal((await getDoctorExecutionMeta(db, DOCTOR_ID))?.isDispensingDoctor, true);

    await db.runAsync("UPDATE launch_surveys SET completed_chemist_ids_json = ? WHERE id = ?", [JSON.stringify([CHEMIST_A, CHEMIST_B]), SURVEY_ID]);
    await saveVisitBundle(db, bundle([CHEMIST_A], 2));
    const survey = await db.getFirstAsync<{ completed_chemist_ids_json: string }>(
      "SELECT completed_chemist_ids_json FROM launch_surveys WHERE id = ?",
      [SURVEY_ID],
    );
    assert.deepEqual(JSON.parse(survey?.completed_chemist_ids_json ?? "[]"), [CHEMIST_A, CHEMIST_B]);
    assert.equal(await getActiveLaunchSurveyForChemist(db, CHEMIST_B, AREA_ID, NOW), null);

    await saveVisitBundle(db, { ...bundle(), products: [{ id: OTHER_PRODUCT_ID, name: "Zinc", category: "Mineral", defaultCompetitors: [] }] });
    assert.deepEqual((await getCachedProducts(db)).map((product) => product.id), [OTHER_PRODUCT_ID]);
  });

  it("keeps MAX(local, server) only while that doctor's visit is still unflushed", async () => {
    const db = await openDb();
    const targetPending = "00000000-0000-4000-8000-000000000511";
    const targetInFlight = "00000000-0000-4000-8000-000000000512";
    const doctorInFlight = "00000000-0000-4000-8000-000000000513";
    const visitPending = "00000000-0000-4000-8000-000000000521";
    const visitInFlight = "00000000-0000-4000-8000-000000000522";
    const occurredAt = "2026-12-14T05:00:00.000Z";
    await db.runAsync(
      `INSERT INTO cached_morning_prefetch (ist_date, user_id, fetched_at, payload_json) VALUES (?, ?, ?, ?)`,
      [
        "2026-12-14",
        USER_ID,
        occurredAt,
        JSON.stringify({
          ist_date: "2026-12-14",
          route_plans: [
            {
              stops: [
                {
                  targets: [
                    { id: targetPending, doctor_id: DOCTOR_ID, target_type: "DOCTOR" },
                    { id: targetInFlight, doctor_id: doctorInFlight, target_type: "DOCTOR" },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    );
    const queue = async (clientUuid: string, targetId: string, status: "PENDING" | "IN_FLIGHT") => {
      await db.runAsync(
        `INSERT INTO local_outbox_queue (client_uuid, priority, event_type, occurred_at, payload_json, created_at, sync_status)
         VALUES (?, 1, 'VISIT_SUBMISSION', ?, ?, ?, ?)`,
        [clientUuid, occurredAt, JSON.stringify({ route_stop_target_id: targetId }), occurredAt, status],
      );
    };
    await queue(visitPending, targetPending, "PENDING");
    await queue(visitInFlight, targetInFlight, "IN_FLIGHT");
    await advanceDoctorCompletedStage(db, DOCTOR_ID, 6);
    await advanceDoctorCompletedStage(db, doctorInFlight, 4);

    const withStages = (stageA: number, stageB: number): MorningBundleResponse => ({
      ...bundle([], stageA),
      doctors: {
        [DOCTOR_ID]: { completedVisitStage: stageA, isDispensingDoctor: true, hasWhatsappNumber: false },
        [doctorInFlight]: { completedVisitStage: stageB, isDispensingDoctor: false, hasWhatsappNumber: true },
      },
    });
    await saveVisitBundle(db, withStages(2, 1));
    assert.equal((await getDoctorExecutionMeta(db, DOCTOR_ID))?.completedVisitStage, 6);
    assert.equal((await getDoctorExecutionMeta(db, DOCTOR_ID))?.isDispensingDoctor, true);
    assert.equal((await getDoctorExecutionMeta(db, doctorInFlight))?.completedVisitStage, 4);
    assert.equal((await getDoctorExecutionMeta(db, doctorInFlight))?.hasWhatsappNumber, true);

    await db.runAsync("UPDATE local_outbox_queue SET sync_status = 'FAILED' WHERE client_uuid = ?", [visitPending]);
    await db.runAsync("UPDATE local_outbox_queue SET sync_status = 'SYNCED' WHERE client_uuid = ?", [visitInFlight]);
    await saveVisitBundle(db, withStages(1, 0));
    assert.equal((await getDoctorExecutionMeta(db, DOCTOR_ID))?.completedVisitStage, 1);
    assert.equal((await getDoctorExecutionMeta(db, doctorInFlight))?.completedVisitStage, 0);
  });

  it("does not lower a stage when an earlier visit arrives after a later one", async () => {
    const db = await openDb();
    await advanceDoctorCompletedStage(db, DOCTOR_ID, 1);
    await advanceDoctorCompletedStage(db, DOCTOR_ID, 8);
    await advanceDoctorCompletedStage(db, DOCTOR_ID, 3);
    assert.equal((await getDoctorExecutionMeta(db, DOCTOR_ID))?.completedVisitStage, 8);
    assert.equal((await getDoctorExecutionMeta(db, DOCTOR_ID))?.isDispensingDoctor, false);
  });
});

describe("morning bundle prefetch", () => {
  it("persists a reachable bundle and keeps it when a later refresh cannot reach the bundle", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("prefetch-bundle.db");
    await runMigrations(db);
    let bundleCalls = 0;
    let offline = false;

    const endpoints: Pick<Endpoints, "getRoutes" | "getProductsPage" | "getMyTerritories" | "getDoctorDetail" | "getChemistDetail" | "getMorningBundle"> = {
      getRoutes: async (query) => ({ from: query.from, to: query.to, items: [], next_cursor: null }),
      getProductsPage: async () => ({ items: [], nextCursor: null }),
      getMyTerritories: async () => {
        throw new ApiError(404, "NOT_FOUND");
      },
      getDoctorDetail: async () => detail(),
      getChemistDetail: async () => detail(),
      getMorningBundle: async () => {
        bundleCalls += 1;
        if (offline) throw new NetworkError(false);
        return bundle();
      },
    };
    const engine = createMorningPrefetch({ getDb: async () => db, endpoints, now: () => NOW });

    const synced = await engine.run({ userId: USER_ID });
    assert.equal(synced.status, "SYNCED_TODAY");
    assert.equal(bundleCalls, 1);
    assert.equal((await getCachedProducts(db))[0]?.id, PRODUCT_ID);
    assert.equal((await getDoctorExecutionMeta(db, DOCTOR_ID))?.completedVisitStage, 2);

    offline = true;
    const again = await engine.run({ userId: USER_ID, force: true });
    assert.equal(again.status, "SYNCED_TODAY");
    assert.equal(again.source, "NETWORK");
    assert.equal((await getCachedProducts(db))[0]?.id, PRODUCT_ID);
    assert.equal((await getDoctorExecutionMeta(db, DOCTOR_ID))?.completedVisitStage, 2);
  });

  it("still fails the prefetch when the morning bundle rejects the session", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("prefetch-auth.db");
    await runMigrations(db);
    const engine = createMorningPrefetch({
      getDb: async () => db,
      endpoints: {
        getRoutes: async (query) => ({ from: query.from, to: query.to, items: [], next_cursor: null }),
        getProductsPage: async () => ({ items: [], nextCursor: null }),
        getMyTerritories: async () => {
          throw new ApiError(404, "NOT_FOUND");
        },
        getDoctorDetail: async () => detail(),
        getChemistDetail: async () => detail(),
        getMorningBundle: async () => {
          throw new ApiError(401, "TOKEN_EXPIRED");
        },
      },
      now: () => NOW,
    });
    await assert.rejects(engine.run({ userId: USER_ID }), (err: unknown) => err instanceof ApiError && err.status === 401);
    assert.deepEqual(await getCachedProducts(db), []);
  });
});
