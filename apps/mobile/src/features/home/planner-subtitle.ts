export type PlannerSubtitle = { text: string; hasEvent: boolean };

/**
 * "My Planner" tile caption: today's personal reminder title (with a gold dot in the UI), otherwise
 * `Nothing scheduled today`. The home screen passes the first reminder stored on the phone for today.
 */
export function resolvePlannerSubtitle(todayEventTitle: string | null | undefined): PlannerSubtitle {
  const title = todayEventTitle?.trim();
  return title ? { text: title, hasEvent: true } : { text: "Nothing scheduled today", hasEvent: false };
}
