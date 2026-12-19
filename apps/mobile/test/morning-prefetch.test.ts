import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Product } from "@dravya/shared";
import { ApiError, NetworkError } from "../src/api/errors";
import type { Endpoints } from "../src/api/endpoints";
import type { RoutePlanListResponse } from "../src/api/read-models";
import { runMigrations } from "../src/storage/database";
import { loadMorningPrefetch, saveMorningPrefetch } from "../src/storage/home-cache";
import { createMorningPrefetch, entityDetailsFromRoutes } from "../src/sync/morning-prefetch";
import { createTempSqliteDriver } from "./support/fakes";
import { payload, plan, stop, target, TODAY, USER_ID, uuid } from "./support/home-fixtures";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const NOW = new Date("2026-12-07T02:44:00.000Z"); // 8:14 AM IST on 2026-12-07
const PRODUCT: Product = {
  id: uuid(),
  name: "Dravya Cough Syrup",
  packaging: "100 ml",
  is_active: true,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

type Calls = { routes: number; products: number; territories: number };

async function setup(options: { offline?: () => boolean; plans?: RoutePlanListResponse["items"]; now?: () => Date } = {}) {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  const db = await temp.driver.open("prefetch.db");
  await runMigrations(db);

  const doctor = target({ kind: "DOCTOR", micro_area_name: "Lokhandwala", area_name: "Andheri West", customer_status: null });
  const chemist = target({ kind: "CHEMIST", micro_area_name: "Versova", area_name: "Andheri West", customer_status: "NEW" });
  const plans = options.plans ?? [plan([stop(1, [doctor]), stop(2, [chemist])])];
  const calls: Calls = { routes: 0, products: 0, territories: 0 };
  const guard = () => {
    if (options.offline?.()) throw new NetworkError(false);
  };

  const endpoints: Pick<Endpoints, "getRoutes" | "getProductsPage" | "getMyTerritories"> = {
    getRoutes: async (query) => {
      calls.routes += 1;
      guard();
      assert.equal(query.from, TODAY);
      assert.equal(query.to, TODAY);
      return { from: query.from, to: query.to, items: plans, next_cursor: null };
    },
    getProductsPage: async () => {
      calls.products += 1;
      guard();
      return { items: [PRODUCT], nextCursor: null };
    },
    getMyTerritories: async () => {
      calls.territories += 1;
      guard();
      const territory = payload([]).territory;
      assert.ok(territory);
      return territory;
    },
  };

  const engine = createMorningPrefetch({ getDb: async () => db, endpoints, now: options.now ?? (() => NOW) });
  return { engine, db, calls, doctor, chemist };
}

describe("morning prefetch engine", () => {
  it("auto-fetches when online and nothing is cached for today's IST date, then caches the bundle", async () => {
    const { engine, db, calls, doctor, chemist } = await setup();

    const result = await engine.run({ userId: USER_ID });

    assert.equal(result.status, "SYNCED_TODAY");
    assert.equal(result.source, "NETWORK");
    assert.equal(result.istDate, TODAY);
    assert.equal(result.fetchedAt, NOW.toISOString());
    assert.equal(result.payload?.route_plans.length, 1);
    assert.equal(result.payload?.products[0]?.id, PRODUCT.id);
    // Micro-area names and the chemist NEW / EXISTING badge come straight from the route targets.
    assert.equal(result.payload?.entity_details[doctor.doctor_id as string]?.micro_area_name, "Lokhandwala");
    assert.equal(result.payload?.entity_details[chemist.chemist_id as string]?.customer_status, "NEW");
    assert.equal(calls.routes, 1);
    assert.equal(calls.territories, 1);

    const cached = await loadMorningPrefetch(db, USER_ID, TODAY);
    assert.equal(cached?.fetchedAt, NOW.toISOString());
    assert.equal(cached?.payload.route_plans.length, 1);
  });

  it("skips the network when today's bundle is already cached, unless force is set", async () => {
    const { engine, calls } = await setup();
    await engine.run({ userId: USER_ID });
    assert.equal(calls.routes, 1);

    const again = await engine.run({ userId: USER_ID });
    assert.equal(again.source, "CACHE");
    assert.equal(again.status, "SYNCED_TODAY");
    assert.equal(calls.routes, 1);

    const forced = await engine.run({ userId: USER_ID, force: true });
    assert.equal(forced.source, "NETWORK");
    assert.equal(calls.routes, 2);
  });

  it("a forced refresh overwrites today's row (new fetched_at, one row)", async () => {
    let clock = NOW;
    const { engine, db } = await setup({ now: () => clock });
    await engine.run({ userId: USER_ID });
    clock = new Date("2026-12-07T05:00:00.000Z");
    await engine.run({ userId: USER_ID, force: true });

    const rows = await db.getAllAsync<{ fetched_at: string }>("SELECT fetched_at FROM cached_morning_prefetch", []);
    assert.deepEqual(rows.map((r) => r.fetched_at), ["2026-12-07T05:00:00.000Z"]);
  });

  it("falls back to today's cached bundle on a NetworkError and reports CACHED_OFFLINE instead of throwing", async () => {
    let offline = false;
    const { engine, db } = await setup({ offline: () => offline });
    await engine.run({ userId: USER_ID });

    offline = true;
    const result = await engine.run({ userId: USER_ID, force: true });

    assert.equal(result.status, "CACHED_OFFLINE");
    assert.equal(result.source, "CACHE");
    assert.equal(result.fetchedAt, NOW.toISOString());
    assert.equal(result.payload?.route_plans.length, 1);
    // The failed refresh must not damage the cached bundle.
    assert.ok(await loadMorningPrefetch(db, USER_ID, TODAY));
  });

  it("reports NOT_DOWNLOADED when offline with nothing cached for today", async () => {
    const { engine } = await setup({ offline: () => true });
    const result = await engine.run({ userId: USER_ID });
    assert.deepEqual(result, { status: "NOT_DOWNLOADED", istDate: TODAY, payload: null, fetchedAt: null, source: "NONE" });
  });

  it("never serves yesterday's bundle as today's, even offline", async () => {
    const { engine, db } = await setup({ offline: () => true });
    await saveMorningPrefetch(db, USER_ID, payload([plan([stop(1, [target()])], { plan_date: "2026-12-06" })], { ist_date: "2026-12-06" }), new Date("2026-12-06T04:00:00.000Z"));

    const result = await engine.run({ userId: USER_ID });
    assert.equal(result.status, "NOT_DOWNLOADED");
    assert.equal(result.payload, null);
  });

  it("treats a 5xx like being offline but surfaces other API errors", async () => {
    const { db } = await setup();
    const failingWith = (status: number, code: string) =>
      createMorningPrefetch({
        getDb: async () => db,
        endpoints: {
          getRoutes: async () => {
            throw new ApiError(status, code);
          },
          getProductsPage: async () => ({ items: [], nextCursor: null }),
          getMyTerritories: async () => {
            throw new ApiError(status, code);
          },
        },
        now: () => NOW,
      });

    assert.equal((await failingWith(503, "SERVICE_UNAVAILABLE").run({ userId: USER_ID })).status, "NOT_DOWNLOADED");
    await assert.rejects(failingWith(403, "FORBIDDEN").run({ userId: USER_ID }), (err) => err instanceof ApiError && err.status === 403);
  });

  it("treats a 404 on the route list as a successful, empty route (online, nothing published)", async () => {
    const { db } = await setup();
    const engine = createMorningPrefetch({
      getDb: async () => db,
      endpoints: {
        getRoutes: async () => {
          throw new ApiError(404, "NOT_FOUND");
        },
        getProductsPage: async () => ({ items: [], nextCursor: null }),
        getMyTerritories: async () => {
          throw new ApiError(404, "NOT_FOUND");
        },
      },
      now: () => NOW,
    });

    const result = await engine.run({ userId: USER_ID, force: true });
    assert.equal(result.status, "SYNCED_TODAY");
    assert.deepEqual(result.payload?.route_plans, []);
  });

  it("concurrent triggers share one download", async () => {
    const { engine, calls } = await setup();
    const [a, b, c] = await Promise.all([engine.run({ userId: USER_ID }), engine.run({ userId: USER_ID }), engine.run({ userId: USER_ID })]);
    assert.equal(calls.routes, 1);
    assert.equal(a.fetchedAt, b.fetchedAt);
    assert.equal(b.fetchedAt, c.fetchedAt);
  });

  it("a manual refresh issued during an auto-prefetch still runs its own download afterwards", async () => {
    const { engine, calls } = await setup();
    const auto = engine.run({ userId: USER_ID });
    const manual = engine.run({ userId: USER_ID, force: true });
    const [autoResult, manualResult] = await Promise.all([auto, manual]);
    assert.equal(autoResult.source, "NETWORK");
    assert.equal(manualResult.source, "NETWORK");
    assert.equal(calls.routes, 2);
  });

  it("a target served without territory labels (older API) is simply absent from entity_details", async () => {
    const { db } = await setup();
    const unlabelled = target({ kind: "DOCTOR" });
    const engine = createMorningPrefetch({
      getDb: async () => db,
      endpoints: {
        getRoutes: async (q) => ({ from: q.from, to: q.to, items: [plan([stop(1, [unlabelled])])], next_cursor: null }),
        getProductsPage: async () => ({ items: [], nextCursor: null }),
        getMyTerritories: async () => {
          throw new ApiError(404, "NOT_FOUND");
        },
      },
      now: () => NOW,
    });
    const result = await engine.run({ userId: USER_ID });
    assert.equal(result.status, "SYNCED_TODAY");
    assert.deepEqual(result.payload?.entity_details, {});
    assert.equal(result.payload?.territory, null);
  });
  it("only keeps plans dated today and reads the cache without the network via readCached", async () => {
    const stale = plan([stop(1, [target()])], { plan_date: "2026-12-08" });
    const { engine, calls } = await setup({ plans: [stale, plan([stop(1, [target()])])] });
    const result = await engine.run({ userId: USER_ID });
    assert.equal(result.payload?.route_plans.length, 1);
    assert.equal(result.payload?.route_plans[0]?.plan_date, TODAY);

    const before = calls.routes;
    const cached = await engine.readCached(USER_ID);
    assert.equal(cached.status, "CACHED_OFFLINE");
    assert.equal(calls.routes, before);
  });
});

describe("entityDetailsFromRoutes", () => {
  it("keys each doctor / chemist once (first occurrence wins) with its labels from the route target", () => {
    const d1 = target({ kind: "DOCTOR", micro_area_name: "Lokhandwala", area_name: "Andheri West" });
    const c1 = target({ kind: "CHEMIST", micro_area_name: "Versova", area_name: "Andheri West", customer_status: "EXISTING" });
    const repeat = { ...d1, id: uuid(), micro_area_name: "Somewhere Else" };
    const details = entityDetailsFromRoutes([plan([stop(1, [d1, c1]), stop(2, [repeat])])]);
    assert.deepEqual(details, {
      [d1.doctor_id as string]: { area_name: "Andheri West", micro_area_name: "Lokhandwala", customer_status: null },
      [c1.chemist_id as string]: { area_name: "Andheri West", micro_area_name: "Versova", customer_status: "EXISTING" },
    });
  });

  it("never gives a doctor a customer badge and drops an unknown chemist status instead of failing the bundle", () => {
    const doctor = target({ kind: "DOCTOR", micro_area_name: "Bandra", customer_status: "NEW" });
    const chemist = target({ kind: "CHEMIST", micro_area_name: "Bandra", customer_status: "SOMETHING_NEW" });
    const details = entityDetailsFromRoutes([plan([stop(1, [doctor, chemist])])]);
    assert.equal(details[doctor.doctor_id as string]?.customer_status, null);
    assert.equal(details[chemist.chemist_id as string]?.customer_status, null);
    assert.equal(details[chemist.chemist_id as string]?.micro_area_name, "Bandra");
  });
});
