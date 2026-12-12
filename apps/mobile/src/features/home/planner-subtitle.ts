export type PlannerSubtitle = { text: string; hasEvent: boolean };

/**
 * "My Planner" tile caption: today's personal planner event title (with a gold dot in the UI), otherwise
 * `Nothing scheduled today`. The personal planner data source ships in Step 4.10; until then callers pass null.
 */
export function resolvePlannerSubtitle(todayEventTitle: string | null | undefined): PlannerSubtitle {
  const title = todayEventTitle?.trim();
  return title ? { text: title, hasEvent: true } : { text: "Nothing scheduled today", hasEvent: false };
}
