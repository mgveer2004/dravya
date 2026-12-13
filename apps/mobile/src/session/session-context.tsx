import NetInfo from "@react-native-community/netinfo";
import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Platform } from "react-native";
import { flusher, session, sessionStore, trackerRuntime } from "../services/runtime";
import { resolveAppRoute, type AppRoute } from "./onboarding-gate";
import type { SessionController } from "./session-controller";
import { toGateState, type SessionState } from "./session-store";

const SYNC_INTERVAL_MS = 30_000;

type SessionContextValue = {
  state: SessionState;
  route: AppRoute;
  actions: SessionController;
};

const SessionContext = createContext<SessionContextValue | null>(null);

const platform = Platform.OS === "ios" ? "ios" : "android";

export function SessionProvider({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(sessionStore.subscribe, sessionStore.getState);
  const authenticated = state.phase === "authenticated";
  const isMr = state.authUser?.role === "MR";
  const wasConnected = useRef<boolean | null>(null);

  useEffect(() => {
    void session.hydrate();
  }, []);

  // App launch / reboot: an MR's open route re-registers tracking, the active stop's geofences and the heartbeat.
  useEffect(() => {
    if (!authenticated || !isMr) return;
    void trackerRuntime.restoreActiveRouteIfNeeded().catch(() => undefined);
  }, [authenticated, isMr]);

  // Reconnect: flush after 1–5 s of jitter. Periodic: every 30 s while signed in.
  useEffect(() => {
    if (!authenticated) return;
    const unsubscribe = NetInfo.addEventListener((net) => {
      const connected = net.isConnected === true && net.isInternetReachable !== false;
      if (connected && wasConnected.current === false) flusher.scheduleReconnectFlush();
      wasConnected.current = connected;
    });
    const timer = setInterval(() => {
      void flusher.flushNow().catch(() => undefined);
    }, SYNC_INTERVAL_MS);
    return () => {
      unsubscribe();
      clearInterval(timer);
      wasConnected.current = null;
    };
  }, [authenticated]);

  // Returning from OS Settings or the background: re-check permissions and resume sync.
  useEffect(() => {
    if (!authenticated) return;
    const sub = AppState.addEventListener("change", (next) => {
      if (next !== "active") return;
      void session.refreshLocation();
      void session.refreshPendingCount();
      flusher.scheduleReconnectFlush();
    });
    return () => sub.remove();
  }, [authenticated]);

  const value = useMemo<SessionContextValue>(
    () => ({ state, route: resolveAppRoute(toGateState(state, platform)), actions: session }),
    [state],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside <SessionProvider>");
  return value;
}
