import type { MrSummaryResponse } from "@dravya/shared";
import type { Endpoints } from "../../api/endpoints";
import { EOD_LOAD_FAILED, EOD_REFRESH_FAILED } from "./screen-model";

/** Single-day `GET /api/reports/mr-summary?from=<date>&to=<date>`: the only shape that carries `eod_detail`. */
export function fetchEodReport(api: Pick<Endpoints, "getMrSummary">, date: string, signal: AbortSignal): Promise<MrSummaryResponse> {
  return api.getMrSummary({ from: date, to: date }, signal);
}

export type EodReportState = {
  /** The IST date this state describes. */
  date: string;
  status: "loading" | "ready" | "error";
  response: MrSummaryResponse | null;
  /** Pull-to-refresh in flight over already-loaded content. */
  refreshing: boolean;
  /** Load failure (status "error") or a soft refresh failure over kept content (status "ready"). */
  message: string | null;
};

export type EodReportLoader = {
  /** Fresh load for `date`: clears any other day's content. Also the Retry action. */
  load: (date: string) => Promise<void>;
  /** Keeps the shown report while re-fetching the same date; behaves like `load` for any other date. */
  refresh: (date: string) => Promise<void>;
  /** Drops every in-flight response (screen unmount). */
  cancel: () => void;
  getState: () => EodReportState;
};

export function initialEodState(date: string): EodReportState {
  return { date, status: "loading", response: null, refreshing: false, message: null };
}

/**
 * One request per selected day. Every request gets a fresh id and aborts the previous one, and only the latest id
 * may write state, so tapping `<` / `>` quickly never lets a slower, older response overwrite the selected day.
 */
export function createEodReportLoader(deps: {
  fetchReport: (date: string, signal: AbortSignal) => Promise<MrSummaryResponse>;
  onChange: (state: EodReportState) => void;
  initialDate: string;
}): EodReportLoader {
  let state = initialEodState(deps.initialDate);
  let latest = 0;
  let controller: AbortController | null = null;

  const set = (next: EodReportState) => {
    state = next;
    deps.onChange(next);
  };

  const run = async (date: string, keepContent: boolean) => {
    const id = ++latest;
    controller?.abort();
    const current = new AbortController();
    controller = current;
    const kept = keepContent && state.date === date && state.response !== null ? state.response : null;
    set(kept ? { ...state, refreshing: true, message: null } : initialEodState(date));
    try {
      const response = await deps.fetchReport(date, current.signal);
      if (id !== latest) return;
      set({ date, status: "ready", response, refreshing: false, message: null });
    } catch {
      if (id !== latest) return;
      set(
        kept
          ? { date, status: "ready", response: kept, refreshing: false, message: EOD_REFRESH_FAILED }
          : { date, status: "error", response: null, refreshing: false, message: EOD_LOAD_FAILED },
      );
    } finally {
      if (controller === current) controller = null;
    }
  };

  return {
    load: (date) => run(date, false),
    refresh: (date) => run(date, true),
    cancel: () => {
      latest += 1;
      controller?.abort();
      controller = null;
    },
    getState: () => state,
  };
}
