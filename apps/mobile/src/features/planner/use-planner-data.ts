import type { MrPlannerRoute } from "@dravya/shared";
import { useCallback, useEffect, useState } from "react";
import { useIsOnline, useUserId } from "../../home/use-home-data";
import { database, endpoints } from "../../services/runtime";
import { readPlannerCache, writePlannerCache } from "../../storage/insight-cache";
import { listPlannerEventDates, listPlannerEventsByDate, type PlannerPersonalEvent } from "../../storage/planner-events";
import { OFFLINE_SYNC_MESSAGE, PLANNER_LOAD_FAILED, PLANNER_OFFLINE_EMPTY, PLANNER_REFRESH_FAILED } from "../insights/messages";
import { onlineKeyPart, onlinePhase } from "../insights/online-phase";

export type PlannerRouteState = {
  routes: MrPlannerRoute[];
  ready: boolean;
  refreshing: boolean;
  banner: string | null;
  refresh: () => void;
};

const SIGNED_OUT_ROUTES: PlannerRouteState = {
  routes: [],
  ready: true,
  refreshing: false,
  banner: null,
  refresh: () => undefined,
};

/** Keeps the encrypted planner cache warm for the reminder linker. My Planner does not render these routes. */
export function usePlannerRoutes(range: { from: string; to: string }): PlannerRouteState {
  const userId = useUserId();
  const online = useIsOnline();
  const [routes, setRoutes] = useState<MrPlannerRoute[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const refresh = useCallback(() => setReloadKey((key) => key + 1), []);
  const phase = onlinePhase(online);
  const requestKey = `${userId ?? ""}|${range.from}|${range.to}|${onlineKeyPart(online)}|${reloadKey}`;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const controller = new AbortController();
    const key = requestKey;
    const showSpinner = reloadKey > 0;
    void database
      .get()
      .then(async (db) => {
        if (cancelled) return;
        if (showSpinner) setRefreshing(true);
        let cachedRoutes: MrPlannerRoute[] | null = null;
        try {
          const cached = await readPlannerCache(db, userId, range.from, range.to);
          if (!cancelled && cached) {
            cachedRoutes = cached.routes;
            setRoutes(cached.routes);
            setLoadedKey(key);
            setBanner(null);
          }
        } catch {
          cachedRoutes = null;
        }
        if (cancelled || phase === "unknown") return;
        if (phase === "offline") {
          setRoutes(cachedRoutes ?? []);
          setBanner(cachedRoutes ? OFFLINE_SYNC_MESSAGE : PLANNER_OFFLINE_EMPTY);
          setRefreshing(false);
          setLoadedKey(key);
          return;
        }
        try {
          const live = await endpoints.getMyPlanner({ from: range.from, to: range.to }, controller.signal);
          const writable = await database.get();
          await writePlannerCache(writable, userId, live);
          if (cancelled) return;
          setRoutes(live.routes);
          setBanner(null);
        } catch {
          if (cancelled) return;
          setRoutes(cachedRoutes ?? []);
          setBanner(cachedRoutes ? PLANNER_REFRESH_FAILED : PLANNER_LOAD_FAILED);
        }
        if (!cancelled) {
          setRefreshing(false);
          setLoadedKey(key);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setRoutes([]);
        setBanner(PLANNER_LOAD_FAILED);
        setRefreshing(false);
        setLoadedKey(key);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [userId, phase, range.from, range.to, reloadKey, requestKey]);

  if (!userId) return { ...SIGNED_OUT_ROUTES, refresh };
  const current = loadedKey === requestKey;
  return {
    routes: current ? routes : [],
    ready: current,
    refreshing: !current && reloadKey > 0 ? true : refreshing && current,
    banner: current ? banner : null,
    refresh,
  };
}

export function usePlannerEvents(selectedDate: string, range: { from: string; to: string }): {
  events: PlannerPersonalEvent[];
  dates: string[];
  reload: () => void;
} {
  const userId = useUserId();
  const [events, setEvents] = useState<PlannerPersonalEvent[]>([]);
  const [dates, setDates] = useState<string[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  const requestKey = `${userId ?? ""}|${selectedDate}|${range.from}|${range.to}|${tick}`;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const key = requestKey;
    void database
      .get()
      .then(async (db) => {
        const [day, marked] = await Promise.all([
          listPlannerEventsByDate(db, selectedDate),
          listPlannerEventDates(db, range.from, range.to),
        ]);
        if (cancelled) return;
        setEvents(day);
        setDates(marked);
        setLoadedKey(key);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [userId, selectedDate, range.from, range.to, tick, requestKey]);

  if (!userId || loadedKey !== requestKey) return { events: [], dates: [], reload };
  return { events, dates, reload };
}
