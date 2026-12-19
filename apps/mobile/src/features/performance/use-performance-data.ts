import type { MrPerformanceResponse } from "@dravya/shared";
import { useCallback, useEffect, useState } from "react";
import { useIsOnline, useUserId } from "../../home/use-home-data";
import { database, endpoints } from "../../services/runtime";
import { readPerformanceCache, writePerformanceCache } from "../../storage/insight-cache";
import {
  OFFLINE_SYNC_MESSAGE,
  PERFORMANCE_LOAD_FAILED,
  PERFORMANCE_OFFLINE_EMPTY,
  PERFORMANCE_REFRESH_FAILED,
} from "../insights/messages";
import { onlineKeyPart, onlinePhase } from "../insights/online-phase";

export type PerformanceState = {
  response: MrPerformanceResponse | null;
  ready: boolean;
  refreshing: boolean;
  banner: string | null;
  refresh: () => void;
};

export function usePerformance(period: "month" | "today", monthYear: string): PerformanceState {
  const userId = useUserId();
  const online = useIsOnline();
  const [response, setResponse] = useState<MrPerformanceResponse | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const refresh = useCallback(() => setReloadKey((key) => key + 1), []);
  const phase = onlinePhase(online);
  const requestKey = `${userId ?? ""}|${period}|${monthYear}|${onlineKeyPart(online)}|${reloadKey}`;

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
        let cached: MrPerformanceResponse | null = null;
        try {
          cached = await readPerformanceCache(db, userId, period, monthYear);
          if (!cancelled && cached) {
            setResponse(cached);
            setBanner(null);
            setLoadedKey(key);
          }
        } catch {
          cached = null;
        }
        if (cancelled || phase === "unknown") return;
        if (phase === "offline") {
          setResponse(cached);
          setBanner(cached ? OFFLINE_SYNC_MESSAGE : PERFORMANCE_OFFLINE_EMPTY);
          setRefreshing(false);
          setLoadedKey(key);
          return;
        }
        try {
          const live = await endpoints.getMyPerformance({ period, month: monthYear }, controller.signal);
          const writable = await database.get();
          await writePerformanceCache(writable, userId, live);
          if (cancelled) return;
          setResponse(live);
          setBanner(null);
        } catch {
          if (cancelled) return;
          setResponse(cached);
          setBanner(cached ? PERFORMANCE_REFRESH_FAILED : PERFORMANCE_LOAD_FAILED);
        }
        if (!cancelled) {
          setRefreshing(false);
          setLoadedKey(key);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setResponse(null);
        setBanner(PERFORMANCE_LOAD_FAILED);
        setRefreshing(false);
        setLoadedKey(key);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [userId, phase, period, monthYear, reloadKey, requestKey]);

  if (!userId) return { response: null, ready: true, refreshing: false, banner: null, refresh };
  const current = loadedKey === requestKey;
  return {
    response: current ? response : null,
    ready: current,
    refreshing: !current && reloadKey > 0 ? true : refreshing && current,
    banner: current ? banner : null,
    refresh,
  };
}
