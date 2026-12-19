import { useRouter } from "expo-router";
import { useState } from "react";
import type { RoutePlan } from "../../api/read-models";
import { useToast } from "../../components/toast";
import { useSinglePress } from "../../hooks/use-single-press";
import { ensureAndroidNotificationPermission } from "../../permissions/notification-permission";
import { database, endpoints, trackerRuntime } from "../../services/runtime";
import { publishedTrackingSession } from "./route-lifecycle";
import { syncTrackerConfig } from "./settings-sync";
import { runStartNavigation } from "./start-navigation";
import { TRACKER_COPY } from "./view-models";

/** Start Navigation: pre-flight, start (or resume) the route, and open the map only once that session is published. */
export function useStartNavigation(plan: RoutePlan | null, navigation: "push" | "replace" = "replace") {
  const router = useRouter();
  const toast = useToast();
  const [starting, setStarting] = useState(false);
  const [locationRequired, setLocationRequired] = useState(false);

  const start = useSinglePress(async () => {
    if (!plan) return;
    setStarting(true);
    try {
      const outcome = await runStartNavigation({
        syncConfig: async () => syncTrackerConfig(endpoints, await database.get()),
        requestNotifications: ensureAndroidNotificationPermission,
        startRoute: () => trackerRuntime.startRoute(plan),
      });
      if (outcome.kind === "LOCATION_REQUIRED") {
        setLocationRequired(true);
      } else if (outcome.kind === "ROUTE_ALREADY_ENDED") {
        toast.show(outcome.message, "warning");
      } else {
        if (!publishedTrackingSession(trackerRuntime.getSnapshot(), plan.id)) {
          toast.show("Couldn't start navigation. Try again.", "warning");
          return;
        }
        if (outcome.notificationsHidden) toast.show(TRACKER_COPY.notificationsHidden, "info");
        if (navigation === "push") router.navigate("/(mr)/live-route");
        else router.replace("/(mr)/live-route");
      }
    } catch {
      toast.show("Couldn't start navigation. Try again.", "warning");
    } finally {
      setStarting(false);
    }
  });

  return { start, starting, locationRequired, dismissLocationRequired: () => setLocationRequired(false) };
}
