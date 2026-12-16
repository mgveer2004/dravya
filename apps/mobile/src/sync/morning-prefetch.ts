import type { Product } from "@dravya/shared";
import type { Endpoints } from "../api/endpoints";
import { ApiError, ResponseContractError } from "../api/errors";
import type { MorningBundleResponse } from "../api/morning-bundle";
import type { EntityDetail, MorningPrefetchPayload, MyTerritoriesResponse, RoutePlan } from "../api/read-models";
import { bestEffort, isServerUnreachable, mapWithConcurrency } from "../api/resilience";
import { loadMorningPrefetch, saveMorningPrefetch } from "../storage/home-cache";
import type { SqlDatabase } from "../storage/sql";
import { saveApiProductCatalog, saveVisitBundle } from "../storage/visit-bundle-cache";
import { getCurrentIstDateString } from "../utils/ist-date";

export { getActiveLaunchSurveyForChemist, getCachedProducts, getDoctorExecutionMeta } from "../storage/visit-bundle-cache";

export const ENTITY_DETAIL_CONCURRENCY = 4;
export const ENTITY_DETAIL_CAP = 60;
const PRODUCT_PAGE_SIZE = 100;
const PRODUCT_MAX_PAGES = 10;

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

type PrefetchEndpoints = Pick<Endpoints, "getRoutes" | "getProductsPage" | "getMyTerritories" | "getDoctorDetail" | "getChemistDetail"> &
  Partial<Pick<Endpoints, "getMorningBundle">>;

export type MorningPrefetchDeps = {
  getDb: () => Promise<SqlDatabase>;
  endpoints: PrefetchEndpoints;
  now?: () => Date;
};

export type MorningPrefetchOptions = {
  userId: string;
  /** Pull-to-refresh / "Refresh" / "Download Today's Route": skip the once-per-IST-day shortcut and overwrite the row. */
  force?: boolean;
};

/** Unique doctors / chemists across every stop target of the plans, in route order, capped. */
export function collectEntityRefs(plans: readonly RoutePlan[], cap = ENTITY_DETAIL_CAP): { kind: "doctor" | "chemist"; id: string }[] {
  const seen = new Set<string>();
  const refs: { kind: "doctor" | "chemist"; id: string }[] = [];
  for (const plan of plans) {
    for (const stop of plan.stops) {
      for (const target of stop.targets) {
        const id = target.doctor_id ?? target.chemist_id;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        refs.push({ kind: target.doctor_id ? "doctor" : "chemist", id });
      }
    }
  }
  return refs.slice(0, cap);
}

export function createMorningPrefetch(deps: MorningPrefetchDeps) {
  const now = deps.now ?? (() => new Date());
  let inFlight: { force: boolean; promise: Promise<PrefetchResult> } | null = null;

  const fetchAllProducts = async (): Promise<Product[]> => {
    const products: Product[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < PRODUCT_MAX_PAGES; page += 1) {
      const res = await deps.endpoints.getProductsPage({ limit: PRODUCT_PAGE_SIZE, cursor });
      products.push(...res.items);
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    return products;
  };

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
  const download = async (istDate: string): Promise<{ payload: MorningPrefetchPayload; bundle: MorningBundleResponse | null }> => {
    const [routes, products, territory, bundle] = await Promise.all([
      // The server answering 404 means "no route published for this day": a successful, empty answer, not a failure.
      deps.endpoints.getRoutes({ from: istDate, to: istDate, limit: 100 }).catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return { from: istDate, to: istDate, items: [], next_cursor: null };
        throw err;
      }),
      fetchAllProducts(),
      bestEffort<MyTerritoriesResponse | null>(deps.endpoints.getMyTerritories(), null),
      fetchMorningBundle(),
    ]);
    const routePlans = routes.items.filter((plan) => plan.plan_date === istDate);

    const refs = collectEntityRefs(routePlans);
    const details = await mapWithConcurrency(refs, ENTITY_DETAIL_CONCURRENCY, (ref) =>
      bestEffort<EntityDetail | null>(
        ref.kind === "doctor" ? deps.endpoints.getDoctorDetail(ref.id) : deps.endpoints.getChemistDetail(ref.id),
        null,
      ),
    );
    const entityDetails: Record<string, EntityDetail> = {};
    refs.forEach((ref, index) => {
      const detail = details[index];
      if (detail) entityDetails[ref.id] = detail;
    });

    return {
      payload: {
        ist_date: istDate,
        route_plans: routePlans,
        products,
        territory: territory?.role === "MR" ? territory : null,
        entity_details: entityDetails,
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
      const downloaded = await download(istDate);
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
