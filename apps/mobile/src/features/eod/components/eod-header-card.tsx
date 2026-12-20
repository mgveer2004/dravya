import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { EodHeaderView } from "../screen-model";
import { ToneBadge } from "./eod-ui";

/** Selected IST day, the route's Areas, its status, start / end times and the MR's own EOD note. */
export function EodHeaderCard({ header, noteLabel = "Your EOD note" }: { header: EodHeaderView; noteLabel?: string }) {
  return (
    <View style={styles.card}>
      <View style={styles.top}>
        <View style={styles.titles}>
          <Text style={styles.date} maxFontSizeMultiplier={fontScale.header}>
            {header.dateLabel}
          </Text>
          <View style={styles.areaRow}>
            <Ionicons name="location-outline" size={14} color={colors.textSecondary} />
            <Text style={styles.area}>{header.areaText}</Text>
          </View>
        </View>
        <ToneBadge label={header.status.label} tone={header.status.tone} />
      </View>
      <View style={styles.times}>
        <TimeCell icon="play-circle-outline" label="Started" value={header.startedText} />
        <View style={styles.divider} />
        <TimeCell icon="stop-circle-outline" label="Ended" value={header.endedText} />
      </View>
      {header.note ? (
        <View style={styles.note} accessibilityLabel={`${noteLabel}: ${header.note}`}>
          <Text style={styles.noteLabel}>{noteLabel}</Text>
          <Text style={styles.noteText}>{header.note}</Text>
        </View>
      ) : null}
    </View>
  );
}

function TimeCell({ icon, label, value }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string }) {
  return (
    <View style={styles.timeCell} accessible accessibilityLabel={`${label}: ${value === "—" ? "not yet" : value}`}>
      <Ionicons name={icon} size={16} color={colors.goldText} />
      <Text style={styles.timeLabel} numberOfLines={1}>
        {label}
      </Text>
      <Text style={styles.timeValue} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    padding: spacing.md,
    gap: spacing.sm,
    ...shadows.card,
  },
  top: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  titles: { flex: 1, minWidth: 0, gap: spacing.xxs },
  date: { ...typography.title, color: colors.text },
  areaRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xxs },
  area: { ...typography.body, color: colors.textSecondary, flexShrink: 1, minWidth: 0 },
  times: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.sectionSheet,
    borderRadius: radii.md,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  timeCell: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: spacing.xxs },
  timeLabel: { ...typography.caption, color: colors.textSecondary, flexShrink: 1 },
  timeValue: { ...typography.bodyStrong, ...tabularNums, color: colors.text, flexShrink: 0 },
  divider: { width: 1, alignSelf: "stretch", backgroundColor: colors.borderWarm, marginHorizontal: spacing.sm },
  note: {
    backgroundColor: colors.surfaceTint,
    borderLeftWidth: 3,
    borderLeftColor: colors.goldRing,
    borderRadius: radii.sm,
    padding: spacing.sm,
    gap: spacing.xxs,
  },
  noteLabel: { ...typography.eyebrow, color: colors.goldText },
  noteText: { ...typography.body, color: colors.text, lineHeight: 21 },
});
