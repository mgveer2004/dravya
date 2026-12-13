import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { trackerRuntime } from "../../services/runtime";
import { isLocationReady } from "./adapters";

/**
 * Live Route permission gate: re-reads the grants (never prompts) on mount and whenever the app returns to the
 * foreground. Location revoked mid-route blocks the screen; once it is back the open route re-arms its tracking.
 */
export function useLocationGate(enabled: boolean): boolean {
  const [blocked, setBlocked] = useState(false);
  const wasBlocked = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const check = async () => {
      const status = await trackerRuntime.location.getPermissions().catch(() => null);
      if (cancelled || !status) return;
      const ready = isLocationReady(status);
      if (ready && wasBlocked.current) void trackerRuntime.restoreActiveRouteIfNeeded().catch(() => undefined);
      wasBlocked.current = !ready;
      setBlocked(!ready);
    };
    void check();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void check();
    });
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [enabled]);

  return enabled && blocked;
}
