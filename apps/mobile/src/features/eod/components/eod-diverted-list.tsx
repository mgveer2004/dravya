import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { EodDivertedCard } from "../screen-model";
import { EodCard, ToneBadge } from "./eod-ui";

/** Stops the MR diverted (oldest first), then the ones the end of day closed unworked (stop order). */
export function EodDivertedList({ stops }: { stops: readonly EodDivertedCard[] }) {
  return (
    <EodCard title="Diverted / Skipped Stops" icon="arrow-redo-outline" count={stops.length}>
      {stops.map((stop) => (
        <DivertedStop key={stop.id} stop={stop} />
      ))}
    </EodCard>
  );
}

function DivertedStop({ stop }: { stop: EodDivertedCard }) {
  const subtitle = stop.microArea ? `${stop.kindLabel} · ${stop.microArea}` : stop.kindLabel;
  return (
    <View style={styles.stop}>
      <View style={styles.top}>
        <View style={styles.titles}>
          <Text style={styles.name}>{stop.name}</Text>
          <Text style={styles.area}>{subtitle}</Text>
        </View>
        <View style={styles.meta}>
          {stop.time ? (
            <Text style={styles.time} maxFontSizeMultiplier={fontScale.header}>
              {stop.time}
            </Text>
          ) : null}
          <ToneBadge label={stop.badge.label} tone={stop.badge.tone} />
        </View>
      </View>
      <Text style={styles.reason}>{stop.reason}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  stop: {
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.hairlineWarm,
    backgroundColor: colors.porcelain,
    padding: spacing.sm,
    gap: spacing.xs,
  },
  top: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  titles: { flex: 1, flexShrink: 1, minWidth: 0, gap: 2 },
  name: { ...typography.cardTitle, color: colors.text },
  area: { ...typography.caption, color: colors.textSecondary },
  meta: { alignItems: "flex-end", gap: spacing.xxs, flexShrink: 0 },
  time: { ...typography.label, ...tabularNums, color: colors.textSecondary },
  reason: { ...typography.body, color: colors.text, lineHeight: 21 },
});
