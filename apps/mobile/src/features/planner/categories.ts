import type { PlannerEventCategory } from "../../storage/planner-events";
import { colors } from "../../theme/tokens";

export const CATEGORY_OPTIONS: readonly { id: PlannerEventCategory; label: string }[] = [
  { id: "ASM_MEETING", label: "ASM Meeting" },
  { id: "DOCTOR_FOLLOWUP", label: "Doctor Follow-up" },
  { id: "CHEMIST_VISIT", label: "Chemist Visit" },
  { id: "SAMPLE_DROP", label: "Sample Drop" },
  { id: "GENERAL", label: "General Task" },
];

const STYLES = {
  ASM_MEETING: { icon: "people-outline", accent: colors.gold, badge: colors.goldBadge, iconColor: colors.goldText },
  DOCTOR_FOLLOWUP: { icon: "medkit-outline", accent: colors.status.info.fg, badge: colors.status.info.bg, iconColor: colors.status.info.fg },
  CHEMIST_VISIT: { icon: "storefront-outline", accent: colors.field.primary, badge: colors.field.primaryTint, iconColor: colors.field.primary },
  SAMPLE_DROP: { icon: "cube-outline", accent: colors.pendingAmber, badge: colors.status.warning.bg, iconColor: colors.status.warning.fg },
  GENERAL: { icon: "checkbox-outline", accent: colors.textSecondary, badge: colors.surfaceMuted, iconColor: colors.textSecondary },
} as const;

export function categoryStyle(category: PlannerEventCategory) {
  return STYLES[category];
}

export function categoryLabel(category: PlannerEventCategory): string {
  return CATEGORY_OPTIONS.find((option) => option.id === category)?.label ?? "General Task";
}
