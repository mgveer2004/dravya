import { useCallback, useState } from "react";
import { useToast } from "../../components/toast";
import { flusher } from "../../services/runtime";
import { useMorningPrefetch, useMrKpi, useNotificationsSnapshot, useTerritory } from "../../home/use-home-data";
import { useSession } from "../../session/session-context";

/**
 * "Refresh Now" for the MR home: drains the outbox first (so queued work reaches the server), then re-downloads
 * today's route bundle and the KPI / notification / territory snapshots. Never throws; failures surface as toasts.
 */
export function useRefreshNow() {
  const toast = useToast();
  const { actions } = useSession();
  const prefetch = useMorningPrefetch();
  const kpi = useMrKpi();
  const notifications = useNotificationsSnapshot();
  const territory = useTerritory();
  const [refreshing, setRefreshing] = useState(false);

  const refreshNow = useCallback(
    async (opts: { isOnline: boolean | null; pending: number }) => {
      if (opts.isOnline === false) {
        toast.show("No connection. Your work is saved and will sync automatically.", "info");
        return;
      }
      setRefreshing(true);
      try {
        // Always flush: FAILED ROUTE_NOT_STARTED rows are not pending, and Refresh Now is what puts them back on the queue.
        const flush = await flusher.flushNow().catch(() => null);
        if (!flush || (flush.stopReason !== "DRAINED" && flush.stopReason !== "BATCH_LIMIT")) {
          toast.show("Couldn't finish syncing. Will retry automatically.", "warning");
        }
        const outcomes = await Promise.allSettled([actions.refreshBootstrap(), prefetch.refresh(), kpi.refetch(), notifications.refetch(), territory.refetch()]);
        if (outcomes[1].status === "rejected") toast.show("Couldn't refresh today's route. Try again in a moment.", "warning");
      } finally {
        setRefreshing(false);
      }
    },
    [actions, prefetch, kpi, notifications, territory, toast],
  );

  return { refreshNow, refreshing };
}
