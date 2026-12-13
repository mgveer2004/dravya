import { useMemo } from "react";
import type { RoutePlan } from "../../api/read-models";
import { useMrHome } from "../../home/use-mr-home";

/** Today's published plan from the offline morning bundle (the one Home and Route Preview show), or null. */
export function useTodayRoutePlan(): RoutePlan | null {
  const { home, prefetch } = useMrHome();
  const planId = home.kind === "ROUTE" ? home.planId : null;
  const plans = prefetch.result?.payload?.route_plans ?? null;
  return useMemo(() => (planId && plans ? (plans.find((plan) => plan.id === planId) ?? null) : null), [planId, plans]);
}
