import { useEffect, useState } from "react";
import { database } from "../../services/runtime";
import { useSession } from "../../session/session-context";
import { createSyncIssuesController, INITIAL_SYNC_ISSUES_STATE, type RunSync, type SyncIssuesState } from "./sync-issues-controller";

export type SyncIssuesHook = {
  state: SyncIssuesState;
  reload: () => void;
  syncNow: () => void;
  retry: (clientUuid: string) => void;
};

/** The Sync Issues sheet's outbox read: on open, and again whenever the session's outbox counts move while open. */
export function useSyncIssues(visible: boolean, sync: RunSync): SyncIssuesHook {
  const { state: session } = useSession();
  const [state, setState] = useState<SyncIssuesState>(INITIAL_SYNC_ISSUES_STATE);
  const [controller] = useState(() => createSyncIssuesController({ getDb: () => database.get(), onChange: setState }));

  const { pendingOutboxCount, pendingGpsCount, failedOutboxCount } = session;
  useEffect(() => {
    if (visible) void controller.refresh();
  }, [visible, pendingOutboxCount, pendingGpsCount, failedOutboxCount, controller]);

  useEffect(() => () => controller.cancel(), [controller]);

  return {
    state,
    reload: () => void controller.refresh(),
    syncNow: () => void controller.syncNow(sync),
    retry: (clientUuid) => void controller.retry(clientUuid, sync),
  };
}
