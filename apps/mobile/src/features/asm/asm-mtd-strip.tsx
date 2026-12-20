import { StyleSheet, Text, View } from "react-native";
import type { AsmHomeView } from "../../home/asm-home-state";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../theme/tokens";
import { formatInr } from "../performance/format";

/**
 * Month-to-date team strip from the team summary in a 2 x 2 grid: targets met, planned, coverage and team POB. There is
 * no team target endpoint yet, so no target percentage is shown. A snapshot cached before the server sent POB shows "—".
 */
export function AsmMtdStrip({ mtd }: { mtd: AsmHomeView["kpi"]["mtd"] }) {
  const pob = mtd?.pobTotalInr != null ? formatInr(mtd.pobTotalInr) : "—";
  const orders = mtd?.pobOrdersCount != null ? `${mtd.pobOrdersCount} ${mtd.pobOrdersCount === 1 ? "order" : "orders"}` : undefined;
  return (
    <View
      style={styles.strip}
      accessible
      accessibilityLabel={mtd ? `Month to date: ${mtd.met} visits met of ${mtd.planned} planned. POB ${pob}${orders ? `, ${orders}` : ""}` : "Month to date unavailable"}
    >
      <Text style={styles.eyebrow} maxFontSizeMultiplier={fontScale.header}>
        Month to Date · Team
      </Text>
      <View style={styles.row}>
        <Cell value={mtd ? String(mtd.met) : "—"} label="Visits Met" />
        <View style={styles.divider} />
        <Cell value={mtd ? String(mtd.planned) : "—"} label="Planned Targets" />
      </View>
      <View style={styles.rowDivider} />
      <View style={styles.row}>
        <Cell value={mtd?.rate != null ? `${mtd.rate}%` : "—"} label="Coverage" />
        <View style={styles.divider} />
        <Cell value={pob} label="MTD POB" sub={orders} />
      </View>
    </View>
  );
}

function Cell({ value, label, sub }: { value: string; label: string; sub?: string }) {
  return (
    <View style={styles.cell}>
      <Text style={styles.value} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={fontScale.kpi}>
        {value}
      </Text>
      <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
        {label}
      </Text>
      {sub ? (
        <Text style={styles.sub} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
          {sub}
        </Text>
      ) : null}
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
  row: { flexDirection: "row", alignItems: "stretch" },
  cell: { flex: 1, minWidth: 0, alignItems: "center", gap: 2, paddingHorizontal: spacing.xs },
  divider: { width: 1, alignSelf: "stretch", backgroundColor: colors.borderWarm },
  rowDivider: { height: 1, backgroundColor: colors.borderWarm },
  value: { ...typography.kpi, ...tabularNums, color: colors.text },
  label: { ...typography.caption, color: colors.textSecondary },
  sub: { ...typography.micro, color: colors.textMuted },
});
