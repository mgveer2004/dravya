import { StyleSheet, Text, View } from "react-native";
import type { ChemistLinkTier, CustomerStatus, FacilityType } from "@dravya/shared";
import { Badge } from "../../../components/home-ui";
import { colors, fontScale, radii, typography } from "../../../theme/tokens";
import { approvalLabel, CHEMIST_STATUS_LABEL, FACILITY_LABEL, LINK_TIER_LABEL } from "../models";

export function FacilityBadge({ type }: { type: FacilityType }) {
  return <Badge label={FACILITY_LABEL[type]} tone={type === "FRONT_DOOR" ? "brand" : "slate"} icon={type === "FRONT_DOOR" ? "storefront-outline" : "business-outline"} />;
}

/** `Existing` green, `New` indigo (profile screens; Directory cards use the compact `ChemistCornerBadge`). */
export function CustomerBadge({ status }: { status: CustomerStatus }) {
  return <Badge label={CHEMIST_STATUS_LABEL[status]} tone={status === "EXISTING" ? "success" : "info"} />;
}

/** Amber pill shown on anything not yet routable (waiting on the ASM, or a pin re-drop). */
export function PendingBadge({ status }: { status: string }) {
  return <Badge label={status === "PENDING_APPROVAL" ? "Pending" : approvalLabel(status)} tone="warning" icon="time-outline" />;
}

export function ApprovalBadge({ status }: { status: string }) {
  return <Badge label={approvalLabel(status)} tone={status === "ACTIVE" ? "success" : "warning"} />;
}

/** Soft champagne pill used for `Dispensing` / `Independent` on profile screens. */
export function ChampagnePill({ label }: { label: string }) {
  return (
    <View style={styles.pill}>
      <Text style={styles.pillText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
    </View>
  );
}

const TIER_TONE: Record<ChemistLinkTier, { fg: string; bg: string; border: string }> = {
  PRIMARY: { fg: colors.goldText, bg: colors.surfaceTint, border: colors.goldBorder },
  SECONDARY: colors.status.info,
  TERRITORY: { fg: colors.textSecondary, bg: colors.surfaceMuted, border: colors.border },
};

/** Link tier micro-tag: `Primary` soft gold, `Secondary` soft info, `Territory` neutral. */
export function LinkTierTag({ tier }: { tier: ChemistLinkTier }) {
  const tone = TIER_TONE[tier];
  return (
    <View style={[styles.tier, { backgroundColor: tone.bg, borderColor: tone.border }]}>
      <Text style={[styles.tierText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {LINK_TIER_LABEL[tier]}
      </Text>
    </View>
  );
}

/** 20 x 20 corner badge on every Chemist zone: `N` crimson on blush for New, `E` emerald on mint for Existing. */
export function ChemistCornerBadge({ status }: { status: CustomerStatus }) {
  const isNew = status === "NEW";
  return (
    <View
      style={[styles.corner, { backgroundColor: isNew ? colors.chemistNewBg : colors.chemistExistingBg }]}
      accessible
      accessibilityLabel={isNew ? "New chemist" : "Existing chemist"}
    >
      <Text style={[styles.cornerText, { color: isNew ? colors.medallionCrimson : colors.success }]} maxFontSizeMultiplier={fontScale.header}>
        {isNew ? "N" : "E"}
      </Text>
    </View>
  );
}

/** Subtle amber dot used on Directory cards for an entity waiting on ASM approval or still queued offline. */
export function PendingDot({ label = "Pending approval" }: { label?: string }) {
  return <View style={styles.dot} accessible accessibilityLabel={label} />;
}

const styles = StyleSheet.create({
  pill: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radii.pill,
    borderWidth: 1,
    backgroundColor: colors.tabActivePill,
    borderColor: colors.goldBorder,
  },
  pillText: { ...typography.micro, color: colors.goldText, flexShrink: 1 },
  tier: { flexShrink: 1, paddingHorizontal: 6, paddingVertical: 1, borderRadius: radii.pill, borderWidth: 1 },
  tierText: { fontSize: 10.5, lineHeight: 14, fontWeight: "600" },
  corner: { width: 20, height: 20, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  cornerText: { fontSize: 11, lineHeight: 14, fontWeight: "800" },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.pendingAmber },
});
