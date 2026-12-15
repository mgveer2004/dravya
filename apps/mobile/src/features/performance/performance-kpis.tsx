import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, radii, shadows, spacing, tabularNums, typography } from "../../theme/tokens";
import type { PerformanceKpi } from "./screen-model";

const LOOK = {
  coverage: { icon: "pie-chart-outline", badge: colors.goldBadge, border: colors.goldBorder, fg: colors.goldText },
  days: { icon: "calendar-outline", badge: colors.status.info.bg, border: colors.status.info.border, fg: colors.status.info.fg },
  calls: { icon: "medkit-outline", badge: colors.field.primaryTint, border: colors.field.primaryTintBorder, fg: colors.field.primary },
  samples: { icon: "cube-outline", badge: colors.status.warning.bg, border: colors.status.warning.border, fg: colors.status.warning.fg },
} as const;

/** 2×2 field metrics. Core Coverage carries its own share bar. */
export function PerformanceKpis({ kpis }: { kpis: readonly PerformanceKpi[] }) {
  return (
    <View style={styles.grid}>
      {kpis.map((kpi, index) => (
        <View key={kpi.key} style={[styles.cell, index % 2 === 0 ? styles.cellStart : styles.cellEnd, index < 2 ? styles.cellTop : null]}>
          <KpiTile kpi={kpi} />
        </View>
      ))}
    </View>
  );
}

function KpiTile({ kpi }: { kpi: PerformanceKpi }) {
  const look = LOOK[kpi.key];
  const glance = kpi.detail ? `${kpi.value} · ${kpi.detail}` : kpi.value;
  return (
    <View style={styles.card}>
      <View style={[styles.badge, { backgroundColor: look.badge, borderColor: look.border }]}>
        <Ionicons name={look.icon} size={16} color={look.fg} />
      </View>
      <Text style={styles.label}>{kpi.label}</Text>
      <Text style={kpi.key === "coverage" ? styles.coverageValue : styles.value} numberOfLines={1}>
        {kpi.key === "coverage" ? glance : kpi.value}
      </Text>
      {kpi.key === "coverage" && kpi.progress !== null ? (
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${Math.min(Math.max(kpi.progress, 0), 100)}%` }]} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap" },
  cell: { width: "50%" },
  cellStart: { paddingRight: spacing.xxs },
  cellEnd: { paddingLeft: spacing.xxs },
  cellTop: { paddingBottom: spacing.xs },
  card: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    padding: spacing.sm,
    gap: spacing.xxs,
    ...shadows.card,
  },
  badge: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  label: { ...typography.caption, color: colors.textMuted },
  value: { ...typography.kpi, color: colors.text },
  coverageValue: { ...typography.heading, ...tabularNums, color: colors.text },
  track: { height: 6, borderRadius: radii.pill, backgroundColor: colors.sectionSheet, overflow: "hidden", marginTop: spacing.xxs },
  fill: { height: 6, borderRadius: radii.pill, backgroundColor: colors.goldHero },
});
