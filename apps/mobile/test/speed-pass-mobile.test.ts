import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MrPerformanceUncomparedResponseSchema, type MrPerformanceResponse, type MrSummaryResponse, type Product } from "@dravya/shared";
import { QueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { ApiClient } from "../src/api/client";
import { createEndpoints } from "../src/api/endpoints";
import { RouteTargetSchema, type TerritorySnapshot } from "../src/api/read-models";
import { EOD_TODAY_STALE_MS, eodSummaryQueryKey, eodSummaryStaleTime } from "../src/features/eod/report-loader";
import { onlineKeyPart, onlinePhase } from "../src/features/insights/online-phase";
import { fetchSharedTerritory, TERRITORY_STALE_MS, territoryQueryKey, territoryStaleTime } from "../src/home/territory-query";
import { runMigrations } from "../src/storage/database";
import { getCachedProducts } from "../src/storage/visit-bundle-cache";
import type { Loaded } from "../src/sync/home-data";
import { createMorningPrefetch } from "../src/sync/morning-prefetch";
import { refreshProductCatalog } from "../src/sync/product-catalog";
import { createTempSqliteDriver } from "./support/fakes";
import { payload, plan, stop, target, TODAY, USER_ID, uuid } from "./support/home-fixtures";

const src = fileURLToPath(new URL("../src", import.meta.url));
const read = (path: string) => readFileSync(join(src, path), "utf8");

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const NOW = new Date(`${TODAY}T02:44:00.000Z`);
const MR_TERRITORY = payload([]).territory as TerritorySnapshot;

/** Real `createEndpoints` over a fake transport that validates each body with the endpoint's own schema. */
function liveEndpoints(respond: (path: string) => unknown) {
  const paths: string[] = [];
  const request = (async (path: string, options: { schema: z.ZodType }) => {
    paths.push(path);
    return options.schema.parse(respond(path));
  }) as ApiClient["request"];
  return { endpoints: createEndpoints({ request }), paths };
}

function performanceBody(comparison: MrPerformanceResponse["comparison"] | null) {
  return {
    period: "today",
    monthYear: TODAY.slice(0, 7),
    target: null,
    metrics: {
      doctorsMet: 2,
      doctorsPlanned: 4,
      chemistsMet: 1,
      chemistsPlanned: 2,
      coreDoctorsMet: 0,
      coreDoctorsTotal: 0,
      totalPob: 0,
      activeFieldDays: 1,
      avgDoctorCallsPerDay: 2,
      samplesDistributed: 0,
    },
    territoryBreakdown: [],
    comparison,
  };
}

function loadedTerritory(fromCache = false): Loaded<TerritorySnapshot> {
  return { data: MR_TERRITORY, fetchedAt: NOW.toISOString(), fromCache };
}

describe("route targets carry their own territory labels", () => {
  it("parses micro_area_name, area_name and customer_status, and still parses when they are null or omitted", () => {
    const labelled = RouteTargetSchema.parse({ ...target({ kind: "CHEMIST" }), micro_area_name: "Versova", area_name: "Andheri West", customer_status: "NEW" });
    assert.equal(labelled.micro_area_name, "Versova");
    assert.equal(labelled.area_name, "Andheri West");
    assert.equal(labelled.customer_status, "NEW");

    const nulls = RouteTargetSchema.parse({ ...target(), micro_area_name: null, area_name: null, customer_status: null });
    assert.equal(nulls.micro_area_name, null);

    const omitted = RouteTargetSchema.parse(target());
    assert.equal(omitted.micro_area_name, undefined);
    assert.equal(omitted.customer_status, undefined);
  });
});

describe("login: the morning prefetch makes no per-entity requests and shares the territory read", () => {
  it("morning-prefetch.ts has no /doctors/:id or /chemists/:id burst loop", () => {
    const engine = read("sync/morning-prefetch.ts");
    assert.equal(engine.includes("mapWithConcurrency"), false);
    assert.equal(engine.includes("getDoctorDetail"), false);
    assert.equal(engine.includes("getChemistDetail"), false);
    assert.match(engine, /entity_details: entityDetailsFromRoutes\(routePlans\)/);
  });

  it("uses the injected shared territory loader instead of calling GET /api/my-territories itself", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("speed-prefetch.db");
    await runMigrations(db);
    let endpointCalls = 0;
    const loaderCalls: string[] = [];
    const chemist = target({ kind: "CHEMIST", micro_area_name: "Versova", customer_status: "EXISTING" });
    const engine = createMorningPrefetch({
      getDb: async () => db,
      endpoints: {
        getRoutes: async (q) => ({ from: q.from, to: q.to, items: [plan([stop(1, [chemist])])], next_cursor: null }),
        getProductsPage: async () => ({ items: [], nextCursor: null }),
        getMyTerritories: async () => {
          endpointCalls += 1;
          return MR_TERRITORY;
        },
      },
      loadTerritory: async (userId) => {
        loaderCalls.push(userId);
        return MR_TERRITORY;
      },
      now: () => NOW,
    });

    const result = await engine.run({ userId: USER_ID });
    assert.equal(endpointCalls, 0);
    assert.deepEqual(loaderCalls, [USER_ID]);
    assert.deepEqual(result.payload?.territory, MR_TERRITORY);
    assert.equal(result.payload?.entity_details[chemist.chemist_id as string]?.customer_status, "EXISTING");
  });

  it("Home and the prefetch share one [\"territory\", userId] request: in flight it is joined, while fresh it is reused", async () => {
    const queryClient = new QueryClient();
    let loads = 0;
    const load = async () => {
      loads += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return loadedTerritory();
    };
    // Home's useTerritory() and the prefetch both start during login.
    const home = queryClient.fetchQuery({ queryKey: territoryQueryKey(USER_ID), queryFn: load, staleTime: territoryStaleTime });
    const [fromPrefetch] = await Promise.all([fetchSharedTerritory(queryClient, USER_ID, load), home]);
    assert.equal(loads, 1);
    assert.deepEqual(fromPrefetch, MR_TERRITORY);

    await fetchSharedTerritory(queryClient, USER_ID, load);
    assert.equal(loads, 1, "a second prefetch inside the freshness window reuses the cached answer");
    queryClient.clear();
  });

  it("an offline snapshot fallback is re-fetched at once; server data stays fresh for 5 minutes", async () => {
    assert.equal(territoryStaleTime({ state: { data: loadedTerritory(true) } } as Parameters<typeof territoryStaleTime>[0]), 0);
    assert.equal(territoryStaleTime({ state: { data: loadedTerritory(false) } } as Parameters<typeof territoryStaleTime>[0]), TERRITORY_STALE_MS);

    const queryClient = new QueryClient();
    let loads = 0;
    queryClient.setQueryData(territoryQueryKey(USER_ID), loadedTerritory(true));
    await fetchSharedTerritory(queryClient, USER_ID, async () => {
      loads += 1;
      return loadedTerritory();
    });
    assert.equal(loads, 1);
    queryClient.clear();
  });

  it("the composition root and useTerritory() both go through the shared territory key", () => {
    assert.match(read("services/runtime.ts"), /loadTerritory: \(userId\) => fetchSharedTerritory\(queryClient, userId, \(id\) => homeData\.loadTerritory\(id\)\)/);
    assert.match(read("home/use-home-data.ts"), /territoryQueryKey\(userId\)/);
  });
});

describe("Home today KPI skips the month-over-month comparison", () => {
  it("getMyPerformanceUncompared sends compare=false and parses MrPerformanceUncomparedResponseSchema", async () => {
    const live = liveEndpoints(() => performanceBody(null));
    const body = await live.endpoints.getMyPerformanceUncompared({ period: "today", month: TODAY.slice(0, 7) });
    assert.deepEqual(live.paths, [`/api/me/performance?period=today&month=${TODAY.slice(0, 7)}&compare=false`]);
    assert.equal(body.comparison, null);
    assert.equal(MrPerformanceUncomparedResponseSchema.safeParse(performanceBody(null)).success, true);
  });

  it("My Performance's default call is unchanged: no compare param, and a comparison is still required", async () => {
    const live = liveEndpoints(() => performanceBody(null));
    await assert.rejects(live.endpoints.getMyPerformance({ period: "month", month: TODAY.slice(0, 7) }));
    assert.deepEqual(live.paths, [`/api/me/performance?period=month&month=${TODAY.slice(0, 7)}`]);
  });

  it("Home's loader asks for both month and today with compare=false", () => {
    const loader = read("sync/home-data.ts");
    assert.match(loader, /getMyPerformanceUncompared\(\{ period: "today", month \}\)/);
    assert.match(loader, /getMyPerformanceUncompared\(\{ period: "month", month \}\)/);
    assert.doesNotMatch(loader, /getMyPerformance\(/);
  });
});

describe("EOD summary cache", () => {
  it("a past day never goes stale; today is re-read after a minute", () => {
    assert.equal(eodSummaryStaleTime("2026-12-06", TODAY), Infinity);
    assert.equal(eodSummaryStaleTime(TODAY, TODAY), 60_000);
    assert.equal(EOD_TODAY_STALE_MS, 60_000);
  });

  it("switching back to a day already loaded renders from cache without a request", async () => {
    const queryClient = new QueryClient();
    const requested: string[] = [];
    const fetchDay = (date: string) =>
      queryClient.fetchQuery({
        queryKey: eodSummaryQueryKey(USER_ID, date),
        staleTime: eodSummaryStaleTime(date, TODAY),
        queryFn: async () => {
          requested.push(date);
          return { from: date } as unknown as MrSummaryResponse;
        },
      });
    await fetchDay(TODAY);
    await fetchDay("2026-12-06");
    await fetchDay(TODAY);
    await fetchDay("2026-12-06");
    assert.deepEqual(requested, [TODAY, "2026-12-06"]);
    queryClient.clear();
  });
});

describe("Directory and Activity Logs read the phone first", () => {
  it("Directory seeds from the SQLCipher mirror, stays fresh for 5 minutes and spins only on a user pull", () => {
    const hook = read("features/directory/use-directory-data.ts");
    assert.match(hook, /export const DIRECTORY_STALE_MS = 5 \* 60_000;/);
    assert.match(hook, /staleTime: DIRECTORY_STALE_MS/);
    assert.match(hook, /placeholderData: local\.data \?\? undefined/);
    assert.match(hook, /directoryData\.loadCached\(userId as string\)/);
    assert.match(hook, /isRefreshing: pull\.refreshing/);
    assert.match(read("features/directory/components/directory-screen.tsx"), /onRefresh=\{\(\) => void refresh\(\)\}/);
  });

  it("Activity Log Detail reads linked rows from the phone and never mounts the full Directory download", () => {
    const detail = read("features/activity-logs/use-activity-log-detail.ts");
    assert.equal(detail.includes("useDirectoryData("), false);
    assert.match(detail, /const directory = useCachedDirectory\(\);/);
    const hook = read("features/directory/use-directory-data.ts");
    const cached = hook.slice(hook.indexOf("export function useCachedDirectory"));
    assert.match(cached, /useQuery\(\{ \.\.\.directoryQuery\(userId\), enabled: false \}\)/);
  });
});

describe("Products pull-to-refresh refreshes only the catalog", () => {
  it("pages GET /api/products into the encrypted catalog and nothing else", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("speed-products.db");
    await runMigrations(db);
    const product = (name: string): Product => ({
      id: uuid(),
      name,
      packaging: "10 tablets",
      is_active: true,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    const pages = [
      { items: [product("Alpha")], nextCursor: "c1" },
      { items: [product("Beta")], nextCursor: null },
    ];
    const cursors: (string | undefined)[] = [];
    const saved = await refreshProductCatalog({
      getDb: async () => db,
      endpoints: {
        getProductsPage: async (query = {}) => {
          cursors.push(query.cursor);
          return pages[cursors.length - 1] ?? { items: [], nextCursor: null };
        },
      },
    });
    assert.equal(saved, 2);
    assert.deepEqual(cursors, [undefined, "c1"]);
    assert.deepEqual((await getCachedProducts(db)).map((row) => row.name), ["Alpha", "Beta"]);
  });

  it("the Products hook no longer forces a morning prefetch", () => {
    const hook = read("features/products/use-product-catalog.ts");
    assert.match(hook, /refreshProductCatalog\(\{ getDb: \(\) => database\.get\(\), endpoints \}\)/);
    assert.match(hook, /const \{ result, isLoading \} = useMorningPrefetch\(\);/);
    assert.equal(hook.includes("force"), false);
  });
});

describe("My Performance and My Planner fire one request per load", () => {
  it("unknown network state may paint the cache but never fetches; unknown shares the online readiness key", () => {
    assert.equal(onlinePhase(null), "unknown");
    assert.equal(onlinePhase(true), "online");
    assert.equal(onlinePhase(false), "offline");
    assert.equal(onlineKeyPart(null), onlineKeyPart(true));
    assert.notEqual(onlineKeyPart(false), onlineKeyPart(true));
  });

  for (const [file, call] of [
    ["features/performance/use-performance-data.ts", "endpoints.getMyPerformance({ period, month: monthYear }, controller.signal)"],
    ["features/planner/use-planner-data.ts", "endpoints.getMyPlanner({ from: range.from, to: range.to }, controller.signal)"],
  ] as const) {
    it(`${file} waits for NetInfo before the network and aborts on cleanup`, () => {
      const hook = read(file);
      const gate = hook.indexOf('if (cancelled || phase === "unknown") return;');
      assert.ok(gate >= 0 && gate < hook.indexOf(call), "the unknown-network gate precedes the request");
      assert.match(hook, /controller\.abort\(\);/);
      assert.equal(hook.includes("String(online)"), false);
      assert.match(hook, /\}, \[userId, phase, /);
    });
  }
});

describe("NotificationsView", () => {
  it("goes back through the shared navigation gate and clears the bottom inset", () => {
    const view = read("components/notifications-view.tsx");
    assert.match(view, /const goBack = useGuardedBack\("\/"\);/);
    assert.match(view, /onPress=\{goBack\}/);
    assert.match(view, /const insets = useSafeAreaInsets\(\);/);
    assert.match(view, /paddingBottom: spacing\.md \+ insets\.bottom/);
    assert.equal(view.includes("router.back()"), false);
    assert.equal(view.includes("useSinglePress("), false);
  });
});
