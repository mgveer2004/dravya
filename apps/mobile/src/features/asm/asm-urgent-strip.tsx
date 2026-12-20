import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { Badge } from "../../components/home-ui";
import { PressableScale } from "../../components/pressable-scale";
import type { BellCardView } from "../../home/asm-home-state";
import { colors, fontScale, radii, spacing, typography } from "../../theme/tokens";
import { plural } from "./asm-labels";

type AsmUrgentStripProps = {
  bellCards: readonly BellCardView[];
  /** Today's ad-hoc stops awaiting a decision; null (older snapshot) or 0 hides the strip. */
  adHocPending: number | null;
  onOpenApprovals: () => void;
};

/** Renders only while something needs the ASM now: live joint-visit windows and today's undecided ad-hoc stops. */
export function AsmUrgentStrip({ bellCards, adHocPending, onOpenApprovals }: AsmUrgentStripProps) {
  const adHoc = adHocPending ?? 0;
  if (bellCards.length === 0 && adHoc === 0) return null;

  return (
    <View style={styles.root}>
      {bellCards.map((card) => (
        <View
          key={card.id}
          style={styles.joint}
          accessible
          accessibilityLabel={`Joint visit. ${card.mrName} at ${card.targetName}. ${card.minutesLeft} minutes left.`}
        >
          <View style={styles.jointTop}>
            <Badge label="Joint Visit" tone="warning" icon="people-outline" />
            <Badge label={`${card.minutesLeft}m left`} tone={card.minutesLeft <= 5 ? "danger" : "warning"} icon="time-outline" />
          </View>
          <Text style={styles.mr} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {card.mrName}
          </Text>
          <Text style={styles.target} numberOfLines={2}>
            {card.targetName} • {card.targetType === "DOCTOR" ? "Doctor" : "Chemist"}
          </Text>
          <Text style={styles.note}>Confirm Present with GPS proof activates in Step 5.4.</Text>
        </View>
      ))}

      {adHoc > 0 ? (
        <PressableScale
          accessibilityLabel={`${plural(adHoc, "ad-hoc stop")} awaiting your decision. Decide before 9:30 PM IST. Open approvals.`}
          onPress={onOpenApprovals}
          style={styles.adHoc}
        >
          <View style={styles.adHocIcon}>
            <Ionicons name="flag-outline" size={18} color={colors.status.warning.fg} />
          </View>
          <View style={styles.adHocText}>
            <Text style={styles.adHocTitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {plural(adHoc, "ad-hoc stop")} awaiting you
            </Text>
            <Text style={styles.adHocSub} numberOfLines={1}>
              Decide before 9:30 PM IST
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.status.warning.fg} />
        </PressableScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.xs },
  joint: {
    padding: spacing.md,
    gap: spacing.xxs,
    borderRadius: radii.lg,
    backgroundColor: colors.status.warning.bg,
    borderWidth: 1,
    borderColor: colors.status.warning.border,
    borderLeftWidth: 4,
    borderLeftColor: colors.pendingAmber,
  },
  jointTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: spacing.xs, marginBottom: spacing.xxs },
  mr: { ...typography.heading, color: colors.text },
  target: { ...typography.bodyStrong, color: colors.text },
  note: { ...typography.caption, color: colors.textSecondary, marginTop: spacing.xxs },
  adHoc: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: 56,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.status.warning.bg,
    borderWidth: 1,
    borderColor: colors.status.warning.border,
  },
  adHocIcon: { width: 34, height: 34, borderRadius: radii.pill, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  adHocText: { flex: 1, minWidth: 0 },
  adHocTitle: { ...typography.bodyStrong, color: colors.text },
  adHocSub: { ...typography.caption, color: colors.status.warning.fg },
});
