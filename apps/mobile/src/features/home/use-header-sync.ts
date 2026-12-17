import { useIsOnline } from "../../home/use-home-data";
import { useSession } from "../../session/session-context";
import { resolveHeaderSync, type HeaderSyncState } from "./header-sync";

/** The MR sync pill / Sync Status sheet state, from the session's outbox mirror and live connectivity. */
export function useHeaderSync(): HeaderSyncState & { isOnline: boolean | null } {
  const { state } = useSession();
  const isOnline = useIsOnline();
  const sync = resolveHeaderSync({
    pending: state.pendingOutboxCount,
    pendingGps: state.pendingGpsCount,
    isOnline,
    failed: state.failedOutboxCount,
    failedCode: state.failedOutboxCode,
    syncing: state.syncRunning,
    lastSyncStop: state.lastSyncStop,
  });
  return { ...sync, isOnline };
}
