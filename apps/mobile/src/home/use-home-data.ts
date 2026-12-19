import NetInfo from "@react-native-community/netinfo";
import { useQuery, useQueryClient, type Query } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { homeData, morningPrefetch } from "../services/runtime";
import { useSession } from "../session/session-context";
import type { Loaded } from "../sync/home-data";
import type { PrefetchResult } from "../sync/morning-prefetch";
import { territoryQueryKey, territoryStaleTime } from "./territory-query";

/** Null until NetInfo reports once; false only when the device is clearly offline. */
export function useIsOnline(): boolean | null {
  const [online, setOnline] = useState<boolean | null>(null);
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((net) => setOnline(net.isConnected === true && net.isInternetReachable !== false));
    return unsubscribe;
  }, []);
  return online;
}

export function useUserId(): string | null {
  return useSession().state.authUser?.id ?? null;
}

/**
 * Two-phase read: the encrypted snapshot paints instantly (no network), then the live loader replaces it. The loader
 * itself falls back to the same snapshot when the API is unreachable, so errors surface only when nothing is cached.
 */
function useCachedLive<T>(
  key: readonly unknown[],
  userId: string | null,
  peek: (id: string) => Promise<Loaded<T> | null>,
  load: (id: string) => Promise<Loaded<T>>,
  staleTime?: (query: Pick<Query<Loaded<T>>, "state">) => number,
) {
  const enabled = userId !== null;
  const peekQuery = useQuery({
    queryKey: [...key, "peek"],
    queryFn: () => peek(userId as string),
    enabled,
    staleTime: Infinity,
    retry: false,
  });
  const live = useQuery({ queryKey: key, queryFn: () => load(userId as string), enabled, retry: false, ...(staleTime ? { staleTime } : {}) });
  return {
    loaded: live.data ?? peekQuery.data ?? null,
    isRefreshing: live.isFetching,
    error: live.data ? null : live.error,
    refetch: live.refetch,
  };
}

export function useMrKpi() {
  const userId = useUserId();
  return useCachedLive(["mr-kpi", userId], userId, (id) => homeData.peek(id, "MR_KPI"), (id) => homeData.loadMrKpi(id));
}

export function useTerritory() {
  const userId = useUserId();
  return useCachedLive(
    territoryQueryKey(userId),
    userId,
    (id) => homeData.peek(id, "TERRITORY"),
    (id) => homeData.loadTerritory(id),
    territoryStaleTime,
  );
}

export function useAsmHome() {
  const userId = useUserId();
  return useCachedLive(["asm-home", userId], userId, (id) => homeData.peek(id, "ASM_HOME"), (id) => homeData.loadAsmHome(id));
}

export function useNotificationsSnapshot() {
  const userId = useUserId();
  return useCachedLive(
    ["notifications", userId],
    userId,
    (id) => homeData.peek(id, "NOTIFICATIONS"),
    (id) => homeData.loadNotifications(id),
  );
}

/** Unread count for the bell: live notifications first, then the bootstrap count from /api/me. */
export function useUnreadCount(): number {
  const { state } = useSession();
  const { loaded } = useNotificationsSnapshot();
  return loaded?.data.unread_count ?? state.bootstrap?.unread_notification_count ?? 0;
}

const PREFETCH_KEY = "morning-prefetch";

/** Today's offline route bundle (cache first; at most one network download per IST day unless forced). */
export function useMorningPrefetch() {
  const userId = useUserId();
  const queryClient = useQueryClient();
  const query = useQuery<PrefetchResult>({
    queryKey: [PREFETCH_KEY, userId],
    queryFn: () => morningPrefetch.run({ userId: userId as string }),
    enabled: userId !== null,
    retry: false,
    staleTime: 0,
  });

  /** Manual refresh: bypasses the once-per-day shortcut and overwrites today's cached bundle. */
  const refresh = useCallback(async (): Promise<PrefetchResult | null> => {
    if (userId === null) return null;
    const result = await morningPrefetch.run({ userId, force: true });
    queryClient.setQueryData([PREFETCH_KEY, userId], result);
    return result;
  }, [queryClient, userId]);

  return { result: query.data ?? null, isLoading: query.isLoading, error: query.error, refresh };
}

/**
 * Auto-prefetch triggers for MRs: when the session hydrates online (mount) and when the app returns to the
 * foreground or the connection comes back. Concurrent triggers share one request inside the engine.
 */
export function useMorningPrefetchAutoRun(enabled: boolean) {
  const userId = useUserId();
  const queryClient = useQueryClient();
  const wasConnected = useRef<boolean | null>(null);

  useEffect(() => {
    if (!enabled || userId === null) return;
    const rerun = () => void queryClient.invalidateQueries({ queryKey: [PREFETCH_KEY, userId] });

    const appState = AppState.addEventListener("change", (next) => {
      if (next === "active") rerun();
    });
    const net = NetInfo.addEventListener((state) => {
      const connected = state.isConnected === true && state.isInternetReachable !== false;
      if (connected && wasConnected.current === false) rerun();
      wasConnected.current = connected;
    });
    return () => {
      appState.remove();
      net();
      wasConnected.current = null;
    };
  }, [enabled, userId, queryClient]);
}
