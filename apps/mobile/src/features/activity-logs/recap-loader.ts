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

export type RecapState = {
  /** Null until the detail page loads its doctor / chemist. */
  target: RecapTarget | null;
  status: "idle" | "loading" | "ready" | "error";
  list: VisitRecapList | null;
  /** 0 = latest visit; only ever moved by `older` / `newer`. */
  index: number;
  /** Error text: the blocking error card, or (with a list still shown) a failed pull-to-refresh. */
  message: string | null;
  /** Pull-to-refresh in flight while the loaded visits stay on screen. */
  refreshing: boolean;
};

export const IDLE_RECAP_STATE: RecapState = { target: null, status: "idle", list: null, index: 0, message: null, refreshing: false };

export type RecapLoader = {
  /** Loads a doctor / chemist's recaps (supersedes any earlier request). */
  load: (target: RecapTarget) => Promise<void>;
  /** Re-fetches the loaded target from scratch (the error card's Retry). */
  retry: () => Promise<void>;
  /** Pull-to-refresh: re-fetches while the current visit stays visible, then lands on the latest visit. */
  refresh: () => Promise<void>;
  /** `<`: one visit older. Local only: no request. */
  older: () => void;
  /** `>`: one visit newer. Local only: no request. */
  newer: () => void;
  /** Drops any in-flight response without emitting (page unmount). */
  cancel: () => void;
  getState: () => RecapState;
};

/**
 * One request at a time per detail page. Every request gets a fresh id and aborts the previous one, and only the latest
 * id may write state, so leaving the page or refreshing twice never lets a stale response land.
 */
export function createRecapLoader(deps: {
  fetchRecaps: (target: RecapTarget, signal: AbortSignal) => Promise<VisitRecapList>;
  onChange: (state: RecapState) => void;
}): RecapLoader {
  let state = IDLE_RECAP_STATE;
  let latest = 0;
  let controller: AbortController | null = null;

  const set = (next: RecapState) => {
    state = next;
    deps.onChange(next);
  };

  const begin = () => {
    const id = ++latest;
    controller?.abort();
    const current = new AbortController();
    controller = current;
    return { id, current };
  };

  const finish = (current: AbortController) => {
    if (controller === current) controller = null;
  };

  const load = async (target: RecapTarget) => {
    const { id, current } = begin();
    set({ target, status: "loading", list: null, index: 0, message: null, refreshing: false });
    try {
      const list = await deps.fetchRecaps(target, current.signal);
      if (id !== latest) return;
      set({ target, status: "ready", list, index: 0, message: null, refreshing: false });
    } catch (err) {
      if (id !== latest) return;
      set({ target, status: "error", list: null, index: 0, message: recapErrorMessage(err, target.kind), refreshing: false });
    } finally {
      finish(current);
    }
  };

  const refresh = async () => {
    const target = state.target;
    if (!target) return;
    if (state.status !== "ready") return load(target);
    const { id, current } = begin();
    set({ ...state, refreshing: true, message: null });
    try {
      const list = await deps.fetchRecaps(target, current.signal);
      if (id !== latest) return;
      set({ target, status: "ready", list, index: 0, message: null, refreshing: false });
    } catch (err) {
      if (id !== latest) return;
      set({ ...state, refreshing: false, message: recapErrorMessage(err, target.kind) });
    } finally {
      finish(current);
    }
  };

  const page = (step: (index: number, total: number) => number) => {
    if (state.status !== "ready" || !state.list) return;
    const index = step(state.index, state.list.recaps.length);
    if (index !== state.index) set({ ...state, index });
  };

  return {
    load,
    retry: () => (state.target ? load(state.target) : Promise.resolve()),
    refresh,
    older: () => page(stepOlder),
    newer: () => page(stepNewer),
    cancel: () => {
      latest += 1;
      controller?.abort();
      controller = null;
    },
    getState: () => state,
  };
}
