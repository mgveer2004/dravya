import { useEffect, useState } from "react";
import { endpoints } from "../../services/runtime";
import { CLOSED_RECAP_STATE, createRecapLoader, fetchVisitRecaps, type RecapSheetState } from "./recap-loader";
import type { RecapTarget } from "./screen-model";

export type VisitRecapsHook = {
  state: RecapSheetState;
  open: (target: RecapTarget) => void;
  retry: () => void;
  older: () => void;
  newer: () => void;
  close: () => void;
};

/** The recap sheet: one live request per opened doctor / chemist, then `<` / `>` page through it with no network. */
export function useVisitRecaps(): VisitRecapsHook {
  const [state, setState] = useState<RecapSheetState>(CLOSED_RECAP_STATE);
  const [loader] = useState(() =>
    createRecapLoader({
      fetchRecaps: (target, signal) => fetchVisitRecaps(endpoints, target, signal),
      onChange: setState,
    }),
  );

  useEffect(() => () => loader.cancel(), [loader]);

  return {
    state,
    open: (target) => void loader.open(target),
    retry: () => void loader.retry(),
    older: loader.older,
    newer: loader.newer,
    close: loader.close,
  };
}
