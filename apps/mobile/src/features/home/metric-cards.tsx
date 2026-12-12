import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing, tabularNums, typography } from "../../theme/tokens";
import type { TodayMetrics } from "./today-metrics";

type MetricCardsProps = {
  metrics: TodayMetrics;
  /** Calendar-month met visits from the cached KPI snapshot; null (none yet) renders as 0. */
  monthVisits: number | null;
};

/** Three equal white cards: Doctor Visits X / Y, Chemist Checks X, Month Visits X. */
export function MetricCards({ metrics, monthVisits }: MetricCardsProps) {
  return (
    <View style={styles.row}>
      <Metric label="Doctor Visits" value={`${metrics.doctorsMet} / ${metrics.doctorsPlanned}`} />
      <Metric label="Chemist Checks" value={String(metrics.chemistsMet)} />
      <Metric label="Month Visits" value={String(monthVisits ?? 0)} />
    </View>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.card} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.value} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={fontScale.kpi}>
        {value}
      </Text>
      <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 10 },
  card: {
    flex: 1,
    minWidth: 0,
    padding: 14,
    gap: spacing.xxs,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    ...shadows.card,
  },
  value: { ...typography.kpi, ...tabularNums, color: colors.text },
  label: { ...typography.caption, color: colors.textSecondary },
});
