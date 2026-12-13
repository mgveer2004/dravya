import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import type { PillTone, RouteSummaryCounts } from "../view-models";
import { TONE_COLORS } from "./tracker-pill";

type Cell = { label: string; value: number; tone: PillTone };

/** `stage` picks the last cell: still-open visits before End Route, closed-at-end-of-day ones after it. */
export function RouteSummaryGrid({ counts, stage }: { counts: RouteSummaryCounts; stage: "BEFORE_END" | "ENDED" }) {
  const cells: Cell[] = [
    { label: "Planned", value: counts.planned, tone: "neutral" },
    { label: "Submitted", value: counts.submitted, tone: "success" },
    { label: "Did Not Meet", value: counts.didNotMeet, tone: "info" },
    { label: "Diverted", value: counts.diverted, tone: "warning" },
    { label: "Left location", value: counts.leftWithoutSubmit, tone: "danger" },
    stage === "BEFORE_END"
      ? { label: "Will close end-of-day", value: counts.remainingToAutoClose, tone: "neutral" }
      : { label: "Closed end of day", value: counts.endOfDay, tone: "neutral" },
  ];
  return (
    <View style={styles.grid}>
      {cells.map((cell) => {
        const tone = TONE_COLORS[cell.tone];
        const muted = cell.value === 0;
        return (
          <View key={cell.label} style={styles.cell} accessible accessibilityLabel={`${cell.label}: ${cell.value}`}>
            <Text style={[styles.value, { color: muted ? colors.textMuted : tone.fg }]} maxFontSizeMultiplier={fontScale.kpi}>
              {cell.value}
            </Text>
            <Text style={styles.label} numberOfLines={2} maxFontSizeMultiplier={fontScale.header}>
              {cell.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  cell: {
    flexGrow: 1,
    flexBasis: "30%",
    minWidth: 0,
    gap: 2,
    padding: spacing.sm,
    borderRadius: radii.sm,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  value: { ...typography.kpi },
  label: { ...typography.caption, color: colors.textSecondary },
});
