import { VISIT_RECAP_MAX_LIMIT } from "@dravya/shared";
import type { Endpoints } from "../../api/endpoints";
import { stepNewer, stepOlder } from "./activity-logs-helpers";
import { fromChemistRecaps, fromDoctorRecaps, recapErrorMessage, type RecapTarget, type VisitRecapList } from "./screen-model";

/** `GET /api/doctors/:id/visit-recaps` or `GET /api/chemists/:id/visit-recaps`, up to 8 visits, newest first. */
export async function fetchVisitRecaps(
  api: Pick<Endpoints, "getDoctorVisitRecaps" | "getChemistVisitRecaps">,
  target: RecapTarget,
  signal: AbortSignal,
): Promise<VisitRecapList> {
  const options = { limit: VISIT_RECAP_MAX_LIMIT, signal };
  return target.kind === "doctor"
    ? fromDoctorRecaps(await api.getDoctorVisitRecaps(target.id, options))
    : fromChemistRecaps(await api.getChemistVisitRecaps(target.id, options));
}

export type RecapSheetState = {
  /** Null while the sheet is closed. */
  target: RecapTarget | null;
  status: "closed" | "loading" | "ready" | "error";
  list: VisitRecapList | null;
  /** 0 = latest visit; only ever moved by `older` / `newer`. */
  index: number;
  message: string | null;
};

export const CLOSED_RECAP_STATE: RecapSheetState = { target: null, status: "closed", list: null, index: 0, message: null };

export type RecapLoader = {
  /** Opens the sheet on a doctor / chemist and fetches its recaps (supersedes any earlier request). */
  open: (target: RecapTarget) => Promise<void>;
  /** Re-fetches the open target (the error card's Retry). */
  retry: () => Promise<void>;
  /** `<`: one visit older. Local only: no request. */
  older: () => void;
  /** `>`: one visit newer. Local only: no request. */
  newer: () => void;
  /** Closes the sheet and drops any in-flight response. */
  close: () => void;
  /** Drops any in-flight response without emitting (screen unmount). */
  cancel: () => void;
  getState: () => RecapSheetState;
};

/**
 * One request per opened doctor / chemist. Every request gets a fresh id and aborts the previous one, and only the
 * latest id may write state, so closing the sheet or tapping another entity never lets a stale response land.
 */
export function createRecapLoader(deps: {
  fetchRecaps: (target: RecapTarget, signal: AbortSignal) => Promise<VisitRecapList>;
  onChange: (state: RecapSheetState) => void;
}): RecapLoader {
  let state = CLOSED_RECAP_STATE;
  let latest = 0;
  let controller: AbortController | null = null;

  const set = (next: RecapSheetState) => {
    state = next;
    deps.onChange(next);
  };

  const drop = () => {
    latest += 1;
    controller?.abort();
    controller = null;
  };

  const run = async (target: RecapTarget) => {
    const id = ++latest;
    controller?.abort();
    const current = new AbortController();
    controller = current;
    set({ target, status: "loading", list: null, index: 0, message: null });
    try {
      const list = await deps.fetchRecaps(target, current.signal);
      if (id !== latest) return;
      set({ target, status: "ready", list, index: 0, message: null });
    } catch (err) {
      if (id !== latest) return;
      set({ target, status: "error", list: null, index: 0, message: recapErrorMessage(err, target.kind) });
    } finally {
      if (controller === current) controller = null;
    }
  };

  const page = (step: (index: number, total: number) => number) => {
    if (state.status !== "ready" || !state.list) return;
    const index = step(state.index, state.list.recaps.length);
    if (index !== state.index) set({ ...state, index });
  };

  return {
    open: run,
    retry: () => (state.target ? run(state.target) : Promise.resolve()),
    older: () => page(stepOlder),
    newer: () => page(stepNewer),
    close: () => {
      drop();
      set(CLOSED_RECAP_STATE);
    },
    cancel: drop,
    getState: () => state,
  };
}
