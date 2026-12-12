import type { LocationGrant } from "../../session/onboarding-gate";

export type GpsStatus = { label: string; tone: "success" | "warning" | "error" };

/** Profile GPS pill: only "Allow all the time" (foreground + background) satisfies the route-tracking requirement. */
export function resolveGpsStatus(location: LocationGrant | null): GpsStatus {
  if (!location) return { label: "Checking…", tone: "warning" };
  if (location.foreground && location.background) return { label: "Always On", tone: "success" };
  if (location.foreground) return { label: "Limited · set to Always", tone: "warning" };
  return { label: "Off", tone: "error" };
}
