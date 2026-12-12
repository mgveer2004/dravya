import { sizes } from "../theme/tokens";

/** Pure: bar height and bottom padding for a given safe-area inset (62 + inset tall, never tighter than 10 below icons). */
export function getMrTabBarMetrics(bottomInset: number): { height: number; paddingBottom: number } {
  return { height: sizes.tabBarBase + bottomInset, paddingBottom: Math.max(bottomInset, 10) };
}
