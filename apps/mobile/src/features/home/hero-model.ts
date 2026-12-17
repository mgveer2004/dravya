import { stopProgressLabel, type MrHomeState, type RouteStatus } from "../../home/mr-home-state";
import type { PrefetchStatus } from "../../sync/morning-prefetch";
import { resolveRouteEntry } from "../tracker/route-lifecycle";

/** Exact spec copy for the disabled hero states. */
export const HERO_MESSAGES = {
  noVisits: "No visits planned today. Please contact your ASM.",
  offDuty: "You are marked off-duty today.",
  benched: "You have no territory assigned yet. Your ASM will assign one.",
  notDownloaded: "Today's route isn't downloaded yet. Connect to the internet to download it.",
  /** Online, but the route request failed for a non-network reason. Never claims the phone is offline. */
  loadFailed: "Couldn't load today's route. Pull down to try again.",
} as const;

export type HeroModel =
  /** Initial SQLite / API hydration: show a calm skeleton, never a "not downloaded" flash. */
  | { kind: "LOADING" }
  | { kind: "ACTIVE"; status: RouteStatus; title: string; subtitle: string; live: boolean }
  | { kind: "DISABLED"; message: string; canDownload: boolean };

export type HeroInput = {
  home: MrHomeState;
  /** The morning-prefetch query has not produced its first result yet (and has not failed). */
  hydrating: boolean;
  /** Device connectivity; null until first known. */
  isOnline?: boolean | null;
  /** Outcome of the latest morning prefetch (NOT_DOWNLOADED = server unreachable and nothing cached). */
  prefetchStatus?: PrefetchStatus | null;
  /** Today's route on this phone's tracker: OPEN or ENDED here win over a server status that has not synced yet. */
  trackingStatus?: "OPEN" | "ENDED" | null;
  /** Today's IST date. A route whose `istDate` is earlier is ended and is not Resume Active Route. */
  todayIst?: string | null;
};

const plural = (count: number, singular: string) => `${count} ${singular}${count === 1 ? "" : "s"}`;

export function resolveHeroModel({ home, hydrating, isOnline = null, prefetchStatus = null, trackingStatus = null, todayIst = null }: HeroInput): HeroModel {
  // Benched is known from /api/me before any route data exists, so it never needs the skeleton.
  if (home.kind === "BENCHED") return { kind: "DISABLED", message: HERO_MESSAGES.benched, canDownload: false };
  if (hydrating) return { kind: "LOADING" };

  if (home.kind === "NO_ROUTE") {
    switch (home.reason) {
      case "OFF_DAY":
        return { kind: "DISABLED", message: HERO_MESSAGES.offDuty, canDownload: false };
      case "NOT_DOWNLOADED":
        // "Connect to the internet" is only true when we really are offline / the server was unreachable.
        if (isOnline === false || prefetchStatus === "NOT_DOWNLOADED") {
          return { kind: "DISABLED", message: HERO_MESSAGES.notDownloaded, canDownload: true };
        }
        return { kind: "DISABLED", message: HERO_MESSAGES.loadFailed, canDownload: true };
      default:
        return { kind: "DISABLED", message: HERO_MESSAGES.noVisits, canDownload: false };
    }
  }

  const targets = home.doctorCount + home.chemistCount + home.linkedChemistCount;
  const entry = resolveRouteEntry(
    home.status,
    trackingStatus ?? null,
    todayIst ? { routeDate: home.istDate, todayIst } : undefined,
  );
  const status: RouteStatus = entry === "SUMMARY" ? "COMPLETED" : entry === "RESUME" ? "IN_PROGRESS" : "PLANNED";
  if (status === "COMPLETED") {
    return {
      kind: "ACTIVE",
      status,
      title: "View Today's Summary",
      subtitle: stopProgressLabel(home.completedStops, home.totalStops, home.divertedStops),
      live: false,
    };
  }
  const subtitle = `${plural(home.totalStops, "stop")} planned • ${plural(targets, "target")}`;
  if (status === "IN_PROGRESS") return { kind: "ACTIVE", status, title: "Resume Active Route", subtitle, live: true };
  return { kind: "ACTIVE", status, title: "Start Today's Route", subtitle, live: false };
}
