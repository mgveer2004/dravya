import type { MrSummaryResponse } from "@dravya/shared";
import type { Endpoints } from "../../api/endpoints";
import { EOD_LOAD_FAILED, EOD_REFRESH_FAILED } from "./screen-model";

/** Today's EOD still changes as visits sync, so it is re-read after a minute. A past day is final. */
export const EOD_TODAY_STALE_MS = 60_000;
/** Days stay in memory for half an hour after EOD Reports closes, so reopening it paints at once. */
export const EOD_CACHE_MS = 30 * 60_000;

/** Single-day `GET /api/reports/mr-summary?from=<date>&to=<date>`: the only shape that carries `eod_detail`. */
export function fetchEodReport(api: Pick<Endpoints, "getMrSummary">, date: string, signal: AbortSignal): Promise<MrSummaryResponse> {
  return api.getMrSummary({ from: date, to: date }, signal);
}

export const eodSummaryQueryKey = (userId: string | null, date: string) => ["eod", "summary", userId, date] as const;

/** `Infinity` for a strictly past IST date, one minute for today. */
export function eodSummaryStaleTime(date: string, todayIst: string): number {
  return date < todayIst ? Infinity : EOD_TODAY_STALE_MS;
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

export function initialEodState(date: string): EodReportState {
  return { date, status: "loading", response: null, refreshing: false, message: null };
}

/**
 * The screen state for one day's query. Cached content always wins (a failed refresh keeps it with a soft message); a day
 * with nothing cached shows the loader while it fetches and the load error once it fails. `pulling` is the user's pull.
 */
export function toEodReportState(
  date: string,
  query: { data: MrSummaryResponse | undefined; isFetching: boolean; isError: boolean },
  pulling: boolean,
): EodReportState {
  if (query.data) {
    const failed = query.isError && !query.isFetching;
    return { date, status: "ready", response: query.data, refreshing: pulling && query.isFetching, message: failed ? EOD_REFRESH_FAILED : null };
  }
  if (query.isError && !query.isFetching) return { date, status: "error", response: null, refreshing: false, message: EOD_LOAD_FAILED };
  return initialEodState(date);
}
