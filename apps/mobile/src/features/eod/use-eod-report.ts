import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "../../components/toast";
import { useIsOnline, useUserId } from "../../home/use-home-data";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { endpoints, flusher } from "../../services/runtime";
import { useSession } from "../../session/session-context";
import { EOD_CACHE_MS, eodSummaryQueryKey, eodSummaryStaleTime, fetchEodReport, toEodReportState, type EodReportState } from "./report-loader";
import { pendingSyncMessage } from "./screen-model";

export type EodReportHook = {
  report: EodReportState;
  refresh: () => void;
  retry: () => void;
  /** Today-only banner text while local work records wait in the outbox. */
  pendingMessage: string | null;
  syncing: boolean;
  syncNow: () => void;
};

/**
 * Single-day `GET /api/reports/mr-summary?from=<date>&to=<date>`, cached per user and day, plus the outbox state that
 * affects today. A day already loaded renders from memory; switching days aborts the request for the day left behind.
 */
export function useEodReport(date: string, todayIst: string): EodReportHook {
  const userId = useUserId();
  const isOnline = useIsOnline();
  const toast = useToast();
  const { state: session } = useSession();
  const query = useQuery({
    queryKey: eodSummaryQueryKey(userId, date),
    enabled: userId !== null,
    retry: 1,
    staleTime: eodSummaryStaleTime(date, todayIst),
    gcTime: EOD_CACHE_MS,
    queryFn: ({ signal }) => fetchEodReport(endpoints, date, signal),
  });
  const { refetch } = query;
  const pull = useUserRefresh(refetch);
  const [flushing, setFlushing] = useState(false);

  const pendingMessage = pendingSyncMessage({
    selectedDate: date,
    todayIst,
    pendingOutbox: session.pendingOutboxCount,
    pendingGps: session.pendingGpsCount,
  });

  // When today's queued work finishes uploading (here or in the background), re-read the server EOD once.
  const hadPending = useRef(pendingMessage !== null);
  useEffect(() => {
    const hasPending = pendingMessage !== null;
    if (hadPending.current && !hasPending && date === todayIst) void refetch();
    hadPending.current = hasPending;
  }, [pendingMessage, refetch, date, todayIst]);

  const { refresh: pullRefresh } = pull;
  const refresh = useCallback(() => void pullRefresh(), [pullRefresh]);
  const retry = useCallback(() => void refetch(), [refetch]);

  const syncNow = useCallback(() => {
    if (isOnline === false) {
      toast.show("No connection. Your work is saved and will sync automatically.", "info");
      return;
    }
    setFlushing(true);
    void (async () => {
      try {
        const flush = await flusher.flushNow().catch(() => null);
        if (!flush || (flush.stopReason !== "DRAINED" && flush.stopReason !== "BATCH_LIMIT")) {
          toast.show("Couldn't finish syncing. Will retry automatically.", "warning");
        }
        await refetch();
      } finally {
        setFlushing(false);
      }
    })();
  }, [isOnline, toast, refetch]);

  return {
    report: toEodReportState(date, query, pull.refreshing),
    refresh,
    retry,
    pendingMessage,
    syncing: flushing || session.syncRunning,
    syncNow,
  };
}
