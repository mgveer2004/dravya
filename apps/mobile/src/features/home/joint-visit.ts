import type { MorningPrefetchPayload } from "../../api/read-models";

/** Today's published plan has `is_joint_visit_day === true`. Hidden on every normal day. */
export function isJointVisitDay(payload: MorningPrefetchPayload | null, todayIst: string): boolean {
  if (!payload || payload.ist_date !== todayIst) return false;
  return payload.route_plans.some((p) => p.plan_date === todayIst && p.status === "PUBLISHED" && p.is_joint_visit_day === true);
}

/**
 * Banner copy. The route plan only carries the ASM's user id (no name), so until a name is available offline the copy
 * falls back to "your ASM".
 */
export function jointVisitBannerText(asmName: string | null): string {
  const who = asmName && asmName.trim() !== "" ? `ASM ${asmName.trim()}` : "your ASM";
  return `Joint Visit Day — ${who} is scheduled with you today.`;
}
