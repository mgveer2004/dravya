import type { NotificationPermissionResult } from "../../permissions/notification-permission";
import type { StartRouteResult } from "./runtime";

/** Start Navigation never waits longer than this for fresh thresholds; the cached / default config covers the rest. */
export const CONFIG_SYNC_BUDGET_MS = 4000;

export type StartNavigationDeps = {
  /** Best-effort GET /api/tracking-settings into the local cache. */
  syncConfig: () => Promise<unknown>;
  /** Android 13+ POST_NOTIFICATIONS, so the foreground-service notification is visible. */
  requestNotifications: () => Promise<NotificationPermissionResult>;
  startRoute: () => Promise<StartRouteResult>;
  configBudgetMs?: number;
};

export type StartNavigationOutcome =
  | { kind: "STARTED"; resumed: boolean; notificationsHidden: boolean }
  | { kind: "LOCATION_REQUIRED"; message: string }
  | { kind: "ROUTE_ALREADY_ENDED"; message: string };

async function withinBudget(work: Promise<unknown>, budgetMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
  });
  try {
    await Promise.race([work.then(() => undefined, () => undefined), budget]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Start Navigation pre-flight, in order: refresh the thresholds (never blocks: offline / slow keeps the cached
 * values), ask for the Android 13+ notification permission (a denial is only a tip), then start the route, which
 * hard-gates on Always-on location. A failure of the start itself propagates to the caller.
 */
export async function runStartNavigation(deps: StartNavigationDeps): Promise<StartNavigationOutcome> {
  await withinBudget(deps.syncConfig(), deps.configBudgetMs ?? CONFIG_SYNC_BUDGET_MS);
  const notifications = await deps.requestNotifications().catch((): NotificationPermissionResult => "NOT_REQUIRED");
  const result = await deps.startRoute();
  if (!result.ok) return { kind: result.code, message: result.message };
  return { kind: "STARTED", resumed: result.resumed, notificationsHidden: notifications === "DENIED" };
}
