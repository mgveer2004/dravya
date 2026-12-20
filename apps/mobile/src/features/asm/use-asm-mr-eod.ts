import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { endpoints } from "../../services/runtime";
import { EOD_CACHE_MS, eodSummaryStaleTime, toEodReportState, type EodReportState } from "../eod/report-loader";
import { asmMrEodQueryKey, describeAsmEodError, retryAsmEod } from "./asm-mr-eod";
import { isMrId } from "./asm-mr-profile";

export type AsmMrEodHook = {
  report: EodReportState;
  /** False for a final error (the MR is not on the ASM's team), so the error card hides Retry. */
  canRetry: boolean;
  refresh: () => void;
  retry: () => void;
};

/**
 * One MR's single-day server EOD (`GET /api/reports/mr-summary?mrId&from=<date>&to=<date>`), cached per MR and day.
 * A manager reads the server's copy only: there is no local outbox or pending-sync state to merge here.
 */
export function useAsmMrEod(mrId: string, date: string, todayIst: string): AsmMrEodHook {
  const query = useQuery({
    queryKey: asmMrEodQueryKey(mrId, date),
    enabled: isMrId(mrId),
    retry: retryAsmEod,
    staleTime: eodSummaryStaleTime(date, todayIst),
    gcTime: EOD_CACHE_MS,
    queryFn: ({ signal }) => endpoints.getMrSummary({ from: date, to: date, mrId }, signal),
  });
  const { refetch } = query;
  const pull = useUserRefresh(refetch);
  const { refresh: pullRefresh } = pull;
  const refresh = useCallback(() => void pullRefresh(), [pullRefresh]);
  const retry = useCallback(() => void refetch(), [refetch]);

  const state = toEodReportState(date, query, pull.refreshing);
  const failure = state.status === "error" ? describeAsmEodError(query.error) : null;
  return {
    report: failure ? { ...state, message: failure.message } : state,
    canRetry: failure?.canRetry ?? true,
    refresh,
    retry,
  };
}
