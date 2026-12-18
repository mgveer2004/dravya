import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "../../components/toast";
import { useIsOnline, useUserId } from "../../home/use-home-data";
import { endpoints, flusher } from "../../services/runtime";
import { useSession } from "../../session/session-context";
import { createEodReportLoader, fetchEodReport, initialEodState, type EodReportState } from "./report-loader";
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

/** Live single-day `GET /api/reports/mr-summary?from=<date>&to=<date>` plus the outbox state that affects today. */
export function useEodReport(date: string, todayIst: string): EodReportHook {
  const userId = useUserId();
  const isOnline = useIsOnline();
  const toast = useToast();
  const { state: session } = useSession();
  const [report, setReport] = useState(() => initialEodState(date));
  const [loader] = useState(() =>
    createEodReportLoader({
      fetchReport: (day, signal) => fetchEodReport(endpoints, day, signal),
      onChange: setReport,
      initialDate: date,
    }),
  );
  const [flushing, setFlushing] = useState(false);

  useEffect(() => {
    if (!userId) return;
    void loader.load(date);
  }, [loader, date, userId]);

  useEffect(() => () => loader.cancel(), [loader]);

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
    if (hadPending.current && !hasPending && date === todayIst) void loader.refresh(date);
    hadPending.current = hasPending;
  }, [pendingMessage, loader, date, todayIst]);

  const refresh = useCallback(() => void loader.refresh(date), [loader, date]);
  const retry = useCallback(() => void loader.load(date), [loader, date]);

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
        await loader.refresh(date);
      } finally {
        setFlushing(false);
      }
    })();
  }, [isOnline, toast, loader, date]);

  return {
    report: report.date === date ? report : initialEodState(date),
    refresh,
    retry,
    pendingMessage,
    syncing: flushing || session.syncRunning,
    syncNow,
  };
}
