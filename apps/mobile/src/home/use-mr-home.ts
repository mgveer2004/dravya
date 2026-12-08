import { useMemo } from "react";
import { useSession } from "../session/session-context";
import { getCurrentIstDateString } from "../utils/ist-date";
import { resolveMrHomeState, resolvePrefetchStrip } from "./mr-home-state";
import { useIsOnline, useMorningPrefetch } from "./use-home-data";

/** Home hero state + prefetch strip for the signed-in MR; shared by Home and Today's Stop List. */
export function useMrHome() {
  const { state } = useSession();
  const isOnline = useIsOnline();
  const prefetch = useMorningPrefetch();
  const isBenched = state.bootstrap?.territory.is_benched ?? false;
  const result = prefetch.result;

  const home = useMemo(
    () => resolveMrHomeState({ isBenched, payload: result?.payload ?? null, todayIst: getCurrentIstDateString() }),
    [isBenched, result],
  );
  const strip = useMemo(() => resolvePrefetchStrip(result, isOnline), [result, isOnline]);

  return { home, strip, isBenched, isOnline, prefetch };
}
