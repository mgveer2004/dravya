import { useMemo } from "react";
import { useTrackerView } from "../features/tracker/use-tracker-snapshot";
import { useSession } from "../session/session-context";
import { getCurrentIstDateString } from "../utils/ist-date";
import { applyTrackerResolutions, countLocalMetVisits } from "./live-progress";
import { resolveMrHomeState, resolvePrefetchStrip } from "./mr-home-state";
import { useIsOnline, useMorningPrefetch } from "./use-home-data";

/** Home hero state + prefetch strip for the signed-in MR; shared by Home and Today's Stop List. */
export function useMrHome() {
  const { state } = useSession();
  const isOnline = useIsOnline();
  const prefetch = useMorningPrefetch();
  const tracker = useTrackerView();
  const isBenched = state.bootstrap?.territory.is_benched ?? false;
  const result = prefetch.result;
  const todayIst = getCurrentIstDateString();

  const routePayload = useMemo(
    () => applyTrackerResolutions(result?.payload ?? null, tracker.state),
    [result?.payload, tracker.state],
  );
  const home = useMemo(
    () => resolveMrHomeState({ isBenched, payload: routePayload, todayIst }),
    [isBenched, routePayload, todayIst],
  );
  const localMetToday = countLocalMetVisits(tracker.state, home.kind === "ROUTE" ? home.planId : null);
  const strip = useMemo(() => resolvePrefetchStrip(result, isOnline), [result, isOnline]);

  return { home, strip, isBenched, isOnline, prefetch, routePayload, localMetToday };
}
