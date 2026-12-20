import { StyleSheet, Text, View } from "react-native";
import type { AsmHomeView } from "../../home/asm-home-state";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../theme/tokens";

/**
 * Month-to-date team strip from the team summary: targets met, planned and coverage. There is no team POB or target
 * endpoint yet, so neither is shown (no placeholder rupees, no fake target percentage).
 */
export function AsmMtdStrip({ mtd }: { mtd: AsmHomeView["kpi"]["mtd"] }) {
  return (
    <View style={styles.strip} accessible accessibilityLabel={mtd ? `Month to date: ${mtd.met} visits met of ${mtd.planned} planned` : "Month to date unavailable"}>
      <Text style={styles.eyebrow} maxFontSizeMultiplier={fontScale.header}>
        Month to Date · Team
      </Text>
      <View style={styles.row}>
        <Cell value={mtd ? String(mtd.met) : "—"} label="Visits Met" />
        <View style={styles.divider} />
        <Cell value={mtd ? String(mtd.planned) : "—"} label="Planned Targets" />
        <View style={styles.divider} />
        <Cell value={mtd?.rate != null ? `${mtd.rate}%` : "—"} label="Coverage" />
      </View>
    </View>
  );
}

function Cell({ value, label }: { value: string; label: string }) {
  return (
    <View style={styles.cell}>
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
  strip: {
    padding: spacing.md,
    gap: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.sectionSheet,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  eyebrow: { ...typography.eyebrow, color: colors.goldText },
  row: { flexDirection: "row", alignItems: "center" },
  cell: { flex: 1, minWidth: 0, alignItems: "center", gap: 2 },
  divider: { width: 1, alignSelf: "stretch", backgroundColor: colors.borderWarm },
  value: { ...typography.kpi, ...tabularNums, color: colors.text },
  label: { ...typography.caption, color: colors.textSecondary },
});
