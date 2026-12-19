import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { SyncIssuesView } from "../sync-issues-model";

/** Needs Attention · Waiting to Sync · GPS pings, side by side. */
export function SyncSummaryStrip({ counts }: { counts: SyncIssuesView["counts"] }) {
  return (
    <View style={styles.strip}>
      <Tile label="Needs Attention" value={counts.needsAttention} tone={counts.needsAttention > 0 ? "error" : "success"} />
      <Tile label="Waiting to Sync" value={counts.waiting} tone={counts.waiting > 0 ? "warning" : "success"} />
      {counts.gps > 0 ? <Tile label="GPS Pings" value={counts.gps} tone="info" /> : null}
    </View>
  );
}

function Tile({ label, value, tone }: { label: string; value: number; tone: keyof typeof colors.status }) {
  const palette = colors.status[tone];
  return (
    <View style={[styles.tile, { backgroundColor: palette.bg, borderColor: palette.border }]} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={[styles.value, { color: palette.fg }]} maxFontSizeMultiplier={fontScale.kpi}>
        {value}
      </Text>
      <Text style={[styles.label, { color: palette.fg }]} numberOfLines={2} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { flexDirection: "row", gap: spacing.xs },
  tile: { flex: 1, minWidth: 0, borderRadius: radii.md, borderWidth: 1, paddingVertical: spacing.xs, paddingHorizontal: spacing.xs, alignItems: "center", gap: 2 },
  value: { ...typography.kpi, ...tabularNums },
  label: { ...typography.micro, textAlign: "center" },
});
