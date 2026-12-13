import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import type { LiveRouteViewModel } from "../view-models";
import { TrackerPill } from "./tracker-pill";

type TopBarProps = {
  progressLabel: string;
  /** Hidden once the route has ended. */
  showEndRoute: boolean;
  onBack: () => void;
  onEndRoute: () => void;
};

/** Back (tracking keeps running) · `Stop X of Y` · a quiet outlined End Route, far from the bottom thumb zone. */
export function LiveRouteTopBar({ progressLabel, showEndRoute, onBack, onEndRoute }: TopBarProps) {
  return (
    <View style={styles.topBar}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back. Tracking keeps running" onPress={onBack} style={styles.iconButton} hitSlop={4}>
        <Ionicons name="arrow-back" size={24} color={colors.text} />
      </Pressable>
      <View style={styles.progress}>
        <View style={styles.progressPill}>
          <Text style={styles.progressText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
            {progressLabel}
          </Text>
        </View>
      </View>
      {showEndRoute ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="End Route"
          onPress={onEndRoute}
          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
          style={({ pressed }) => [styles.endRoute, pressed && styles.pressed]}
        >
          <Text style={styles.endRouteText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            End Route
          </Text>
        </Pressable>
      ) : (
        <View style={styles.iconButton} />
      )}
    </View>
  );
}

type StripProps = Pick<LiveRouteViewModel, "statusPill" | "gps" | "jointVisitDay">;

/** Arrival state, GPS quality and (on a Joint Visit Day) the joint chip, in one compact wrapping row. */
export function LiveRouteStatusStrip({ statusPill, gps, jointVisitDay }: StripProps) {
  return (
    <View style={styles.strip}>
      <TrackerPill label={statusPill.label} tone={statusPill.tone} dot />
      <TrackerPill label={gps.label} tone={gps.tone} icon={gps.kind === "INDOOR" ? "business-outline" : "navigate-outline"} />
      {jointVisitDay ? <TrackerPill label="Joint Visit" tone="brand" icon="people-outline" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: touchTarget.min + spacing.xs },
  iconButton: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  progress: { flex: 1, alignItems: "center", minWidth: 0 },
  progressPill: {
    maxWidth: "100%",
    height: 32,
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.surfaceTint,
  },
  progressText: { ...typography.bodyStrong, ...tabularNums, color: colors.goldInk },
  endRoute: {
    height: 36,
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  pressed: { opacity: 0.85 },
  endRouteText: { ...typography.label, color: colors.text },
  strip: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
});
