import { CustomerStatusSchema } from "@dravya/shared";
import type { Endpoints } from "../api/endpoints";
import { ApiError, ResponseContractError } from "../api/errors";
import type { MorningBundleResponse } from "../api/morning-bundle";
import type { EntityDetail, MorningPrefetchPayload, MyTerritoriesResponse, RoutePlan } from "../api/read-models";
import { bestEffort, isServerUnreachable } from "../api/resilience";
import { loadMorningPrefetch, saveMorningPrefetch } from "../storage/home-cache";
import type { SqlDatabase } from "../storage/sql";
import { saveApiProductCatalog, saveVisitBundle } from "../storage/visit-bundle-cache";
import { getCurrentIstDateString } from "../utils/ist-date";
import { fetchAllProducts } from "./product-catalog";

export { getActiveLaunchSurveyForChemist, getCachedProducts, getDoctorExecutionMeta } from "../storage/visit-bundle-cache";

/**
 * - SYNCED_TODAY: today's bundle is in the encrypted cache and was verified against the server (this run or earlier today).
 * - CACHED_OFFLINE: the server could not be reached; today's previously downloaded bundle is being served.
 * - NOT_DOWNLOADED: nothing for today is cached and the server could not be reached.
 */
export type PrefetchStatus = "SYNCED_TODAY" | "CACHED_OFFLINE" | "NOT_DOWNLOADED";

export type PrefetchResult = {
  status: PrefetchStatus;
  istDate: string;
  payload: MorningPrefetchPayload | null;
  /** ISO instant the cached bundle was downloaded. */
  fetchedAt: string | null;
  /** Where `payload` came from in this run. */
  source: "NETWORK" | "CACHE" | "NONE";
};

type PrefetchEndpoints = Pick<Endpoints, "getRoutes" | "getProductsPage" | "getMyTerritories"> & Partial<Pick<Endpoints, "getMorningBundle">>;

export type MorningPrefetchDeps = {
  getDb: () => Promise<SqlDatabase>;
  endpoints: PrefetchEndpoints;
  /** The app's shared territory read (one GET /api/my-territories for Home and the prefetch). Defaults to the endpoint. */
  loadTerritory?: (userId: string) => Promise<MyTerritoriesResponse>;
  now?: () => Date;
};

export type MorningPrefetchOptions = {
  userId: string;
  /** Pull-to-refresh / "Refresh" / "Download Today's Route": skip the once-per-IST-day shortcut and overwrite the row. */
  force?: boolean;
};

/**
 * Route-card labels per doctor / chemist, read straight from the GET /api/routes targets (first occurrence wins). A target
 * with no labels at all is left out, so cards fall back exactly as they did when a lookup was missing.
 */
export function entityDetailsFromRoutes(plans: readonly RoutePlan[]): Record<string, EntityDetail> {
  const details: Record<string, EntityDetail> = {};
  for (const plan of plans) {
    for (const stop of plan.stops) {
      for (const target of stop.targets) {
        const id = target.doctor_id ?? target.chemist_id;
        if (!id || id in details) continue;
        const status = target.chemist_id ? CustomerStatusSchema.safeParse(target.customer_status) : null;
        const detail: EntityDetail = {
          area_name: target.area_name ?? null,
          micro_area_name: target.micro_area_name ?? null,
          customer_status: status?.success ? status.data : null,
        };
        if (detail.area_name === null && detail.micro_area_name === null && detail.customer_status === null) continue;
        details[id] = detail;
      }
    }
  }
  return details;
}

export function createMorningPrefetch(deps: MorningPrefetchDeps) {
  const now = deps.now ?? (() => new Date());
  const loadTerritory = deps.loadTerritory ?? (() => deps.endpoints.getMyTerritories());
  let inFlight: { force: boolean; promise: Promise<PrefetchResult> } | null = null;

  /**
   * Step 4.5 metadata. Missing on older test doubles, and a network / 5xx / 404 / contract failure leaves the
   * previously cached catalog in place instead of failing the route download.
   */
  const fetchMorningBundle = async (): Promise<MorningBundleResponse | null> => {
    const getBundle = deps.endpoints.getMorningBundle;
    if (!getBundle) return null;
    try {
      return await getBundle();
    } catch (err) {
      if (isServerUnreachable(err) || err instanceof ResponseContractError || (err instanceof ApiError && err.status === 404)) return null;
      throw err;
    }
  };

  /** Everything Home and Route Preview need, composed from the live read endpoints. */
  const download = async (userId: string, istDate: string): Promise<{ payload: MorningPrefetchPayload; bundle: MorningBundleResponse | null }> => {
    const [routes, products, territory, bundle] = await Promise.all([
      // The server answering 404 means "no route published for this day": a successful, empty answer, not a failure.
      deps.endpoints.getRoutes({ from: istDate, to: istDate, limit: 100 }).catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return { from: istDate, to: istDate, items: [], next_cursor: null };
        throw err;
      }),
      fetchAllProducts(deps.endpoints),
      bestEffort<MyTerritoriesResponse | null>(loadTerritory(userId), null),
      fetchMorningBundle(),
    ]);
    const routePlans = routes.items.filter((plan) => plan.plan_date === istDate);

    return {
      payload: {
        ist_date: istDate,
        route_plans: routePlans,
        products,
        territory: territory?.role === "MR" ? territory : null,
        entity_details: entityDetailsFromRoutes(routePlans),
      },
      bundle,
    };
  };

  const execute = async ({ userId, force = false }: MorningPrefetchOptions): Promise<PrefetchResult> => {
    const istDate = getCurrentIstDateString(now());
    const db = await deps.getDb();
    const cached = await loadMorningPrefetch(db, userId, istDate);

    if (cached && !force) {
      return { status: "SYNCED_TODAY", istDate, payload: cached.payload, fetchedAt: cached.fetchedAt, source: "CACHE" };
    }

    try {
      const downloaded = await download(userId, istDate);
      const fetchedAt = now();
      await saveMorningPrefetch(db, userId, downloaded.payload, fetchedAt);
      if (downloaded.bundle) {
        await saveVisitBundle(db, downloaded.bundle);
      } else if (!deps.endpoints.getMorningBundle) {
        // No bundle endpoint on this client. The products list is the whole catalog.
        // A failed bundle request leaves the catalog already on the phone untouched.
        await saveApiProductCatalog(db, downloaded.payload.products);
      }
      return { status: "SYNCED_TODAY", istDate, payload: downloaded.payload, fetchedAt: fetchedAt.toISOString(), source: "NETWORK" };
    } catch (err) {
      if (!isServerUnreachable(err)) throw err;
      return cached
        ? { status: "CACHED_OFFLINE", istDate, payload: cached.payload, fetchedAt: cached.fetchedAt, source: "CACHE" }
        : { status: "NOT_DOWNLOADED", istDate, payload: null, fetchedAt: null, source: "NONE" };
    }
  };

  return {
    /**
     * Runs the prefetch. Concurrent callers share one request (a forced call waits for a non-forced one, then runs
     * its own so a manual refresh is never silently downgraded to the once-per-day shortcut).
     */
    async run(options: MorningPrefetchOptions): Promise<PrefetchResult> {
      const force = options.force === true;
      if (inFlight && (inFlight.force || !force)) return inFlight.promise;

      const previous = inFlight?.promise;
      const promise = (async () => {
        if (previous) await previous.catch(() => undefined);
        return execute(options);
      })();
      const entry = { force, promise };
      inFlight = entry;
      const clear = () => {
        if (inFlight === entry) inFlight = null;
      };
      promise.then(clear, clear);
      return promise;
    },

    /** Reads today's cached bundle without touching the network. */
    async readCached(userId: string): Promise<PrefetchResult> {
      const istDate = getCurrentIstDateString(now());
      const cached = await loadMorningPrefetch(await deps.getDb(), userId, istDate);
      return cached
        ? { status: "CACHED_OFFLINE", istDate, payload: cached.payload, fetchedAt: cached.fetchedAt, source: "CACHE" }
        : { status: "NOT_DOWNLOADED", istDate, payload: null, fetchedAt: null, source: "NONE" };
    },
  };
}

export type MorningPrefetch = ReturnType<typeof createMorningPrefetch>;
