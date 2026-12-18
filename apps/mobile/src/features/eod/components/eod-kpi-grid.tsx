import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing, typography } from "../../../theme/tokens";
import type { EodKpi } from "../screen-model";

const LOOK = {
  doctors: { icon: "medkit-outline", badge: colors.field.primaryTint, border: colors.field.primaryTintBorder, fg: colors.field.primary },
  dnm: { icon: "close-circle-outline", badge: colors.status.warning.bg, border: colors.status.warning.border, fg: colors.status.warning.fg },
  diverted: { icon: "swap-horizontal-outline", badge: colors.status.info.bg, border: colors.status.info.border, fg: colors.status.info.fg },
  chemists: { icon: "storefront-outline", badge: colors.goldBadge, border: colors.goldBorder, fg: colors.goldText },
  adhoc: { icon: "add-circle-outline", badge: colors.surfaceMuted, border: colors.border, fg: colors.textSecondary },
} as const;

/** Two-column wrapping day KPIs; an odd last tile spans the full width so nothing sits orphaned at half size. */
export function EodKpiGrid({ kpis }: { kpis: readonly EodKpi[] }) {
  const lastSpans = kpis.length % 2 === 1;
  return (
    <View style={styles.grid}>
      {kpis.map((kpi, index) => {
        const full = lastSpans && index === kpis.length - 1;
        return (
          <View key={kpi.key} style={full ? styles.cellFull : styles.cell}>
            <KpiTile kpi={kpi} />
          </View>
        );
      })}
    </View>
  );
}

function KpiTile({ kpi }: { kpi: EodKpi }) {
  const look = LOOK[kpi.key];
  return (
    <View style={styles.card} accessible accessibilityLabel={`${kpi.label}: ${kpi.value}${kpi.detail ? `. ${kpi.detail}` : ""}`}>
      <View style={styles.top}>
        <View style={[styles.badge, { backgroundColor: look.badge, borderColor: look.border }]}>
          <Ionicons name={look.icon} size={16} color={look.fg} />
        </View>
        <Text style={styles.value} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
          {kpi.value}
        </Text>
      </View>
      <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
        {kpi.label}
      </Text>
      {kpi.detail ? <Text style={styles.detail}>{kpi.detail}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -spacing.xxs, rowGap: spacing.xs },
  cell: { width: "50%", paddingHorizontal: spacing.xxs },
  cellFull: { width: "100%", paddingHorizontal: spacing.xxs },
  card: {
    flex: 1,
    minWidth: 0,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    padding: spacing.sm,
    gap: spacing.xxs,
    ...shadows.card,
  },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  badge: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  value: { ...typography.kpi, color: colors.text, flexShrink: 1 },
  label: { ...typography.label, color: colors.textSecondary },
  detail: { ...typography.caption, color: colors.textMuted },
});
