import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, shadows, spacing, tabularNums, touchTarget, typography, type StatusTone } from "../../../theme/tokens";
import type { LiveRouteViewModel, PillTone } from "../view-models";
import { TONE_COLORS } from "./tracker-pill";

type Props = Pick<LiveRouteViewModel, "statusPill" | "gps" | "jointVisitDay"> & {
  /** Hidden once the route has ended. */
  showEndRoute: boolean;
  onBack: () => void;
  onEndRoute: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
};

/** Arrived reads in soft emerald, Driving in warm champagne; the rest keep their semantic tint. */
const STATUS_TONES: Partial<Record<PillTone, StatusTone>> = {
  success: { fg: colors.field.primary, bg: colors.field.primaryTint, border: colors.field.primaryTintBorder },
  brand: { fg: colors.field.bronze, bg: colors.field.control, border: colors.field.controlBorder },
};

/**
 * Floating chrome over the satellite map: Back (tracking keeps running) · the real-name status pill with a compact GPS
 * chip and Joint Visit marker · crimson End Route, far from the bottom thumb zone.
 */
export function LiveRouteHeader({ statusPill, gps, jointVisitDay, showEndRoute, onBack, onEndRoute, onLayout }: Props) {
  const back = useSinglePress(onBack);
  const end = useSinglePress(onEndRoute);
  const tone = STATUS_TONES[statusPill.tone] ?? TONE_COLORS[statusPill.tone];
  const gpsTone = TONE_COLORS[gps.tone];

  return (
    <View style={styles.bar} onLayout={onLayout} pointerEvents="box-none">
      <PressableScale accessibilityRole="button" accessibilityLabel="Back. Tracking keeps running" onPress={back} hitSlop={4} style={styles.back}>
        <Ionicons name="arrow-back" size={22} color={colors.text} />
      </PressableScale>

      <View style={styles.center} pointerEvents="box-none">
        <View style={[styles.status, { backgroundColor: tone.bg, borderColor: tone.border }]} accessible accessibilityRole="header" accessibilityLabel={statusPill.label}>
          <View style={[styles.dot, { backgroundColor: tone.fg }]} />
          <Text style={[styles.statusText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {statusPill.label}
          </Text>
        </View>
        <View style={styles.chips}>
          <View style={styles.chip} accessible accessibilityLabel={`GPS ${gps.label}`}>
            <View style={[styles.chipDot, { backgroundColor: gpsTone.fg }]} />
            <Text style={styles.chipText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {gps.label}
            </Text>
          </View>
          {jointVisitDay ? (
            <View style={styles.chip} accessible accessibilityLabel="Joint Visit day">
              <Ionicons name="people-outline" size={12} color={colors.goldText} />
              <Text style={styles.chipText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                Joint Visit
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      {showEndRoute ? (
        <PressableScale accessibilityRole="button" accessibilityLabel="End Route" onPress={end} hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }} style={styles.endRoute}>
          <Ionicons name="flag-outline" size={16} color={colors.field.danger} />
          <Text style={styles.endRouteText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            End Route
          </Text>
        </PressableScale>
      ) : (
        <View style={styles.spacer} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs, paddingHorizontal: spacing.sm },
  back: {
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderElevated,
    ...shadows.floating,
  },
  center: { flex: 1, minWidth: 0, alignItems: "center", gap: spacing.xxs },
  status: {
    maxWidth: "100%",
    height: touchTarget.min,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    ...shadows.floating,
  },
  dot: { width: 8, height: 8, borderRadius: radii.pill },
  statusText: { ...typography.bodyStrong, flexShrink: 1 },
  chips: { flexDirection: "row", gap: spacing.xxs, maxWidth: "100%" },
  chip: {
    height: 24,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: colors.field.mapPill,
    ...shadows.card,
  },
  chipDot: { width: 6, height: 6, borderRadius: radii.pill },
  chipText: { ...typography.micro, ...tabularNums, color: colors.textSecondary, flexShrink: 1 },
  endRoute: {
    height: touchTarget.min,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.field.dangerTint,
    borderWidth: 1,
    borderColor: colors.field.dangerBorder,
    ...shadows.floating,
  },
  endRouteText: { ...typography.label, fontWeight: "700", color: colors.field.danger },
  spacer: { width: touchTarget.min },
});
