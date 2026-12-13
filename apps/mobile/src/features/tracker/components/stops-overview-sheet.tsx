import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SheetModal } from "../../../components/sheet-modal";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { StopOverviewRow } from "../view-models";
import { TrackerPill } from "./tracker-pill";

/** Read-only list of today's stops and where each one stands. */
export function StopsOverviewSheet({ stops, onClose }: { stops: readonly StopOverviewRow[]; onClose: () => void }) {
  return (
    <SheetModal visible title="Today's Stops" onClose={onClose}>
      <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
        {stops.map((stop) => (
          <View key={stop.stopId} style={[styles.row, stop.active && styles.rowActive]} accessible accessibilityLabel={`Stop ${stop.number}, ${stop.title}, ${stop.status.label}`}>
            <View style={[styles.seq, stop.active && styles.seqActive]}>
              <Text style={styles.seqText} maxFontSizeMultiplier={fontScale.kpi}>
                {stop.number}
              </Text>
            </View>
            <View style={styles.body}>
              <Text style={styles.title} numberOfLines={1}>
                {stop.title}
              </Text>
              <Text style={styles.detail} numberOfLines={1}>
                {stop.detail}
              </Text>
            </View>
            <TrackerPill label={stop.status.label} tone={stop.status.tone} />
          </View>
        ))}
      </ScrollView>
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.xs, paddingBottom: spacing.xs },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.row,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  rowActive: { borderColor: colors.goldBorder, backgroundColor: colors.surfaceTint },
  seq: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  seqActive: { backgroundColor: colors.surface, borderColor: colors.goldBorder },
  seqText: { ...typography.bodyStrong, ...tabularNums, color: colors.text },
  body: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...typography.cardTitle, color: colors.text },
  detail: { ...typography.caption, color: colors.textMuted },
});
