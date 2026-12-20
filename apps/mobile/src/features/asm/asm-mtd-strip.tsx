import { StyleSheet, Text, View, type TextStyle } from "react-native";
import type { AsmHomeView } from "../../home/asm-home-state";
import { colors, fontScale, radii, shadows, spacing, tabularNums, typography } from "../../theme/tokens";
import { formatInr } from "../performance/format";

/**
 * Month-to-date team strip from the team summary in a 2 x 2 grid on the espresso card: targets met, planned, coverage
 * and team POB (gold). There is no team target endpoint yet, so no target percentage is shown. A snapshot cached before
 * the server sent POB shows "—".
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
        <Cell value={pob} label="MTD POB" sub={orders} valueStyle={styles.pobValue} />
      </View>
    </View>
  );
}

function Cell({ value, label, sub, valueStyle }: { value: string; label: string; sub?: string; valueStyle?: TextStyle }) {
  return (
    <View style={styles.cell}>
      <Text style={[styles.value, valueStyle]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={fontScale.kpi}>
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
    backgroundColor: colors.espresso,
    borderWidth: 1,
    borderColor: colors.espressoBorder,
    ...shadows.card,
  },
  eyebrow: { ...typography.eyebrow, color: colors.espressoGold },
  row: { flexDirection: "row", alignItems: "stretch" },
  cell: { flex: 1, minWidth: 0, alignItems: "center", gap: 2, paddingHorizontal: spacing.xs },
  divider: { width: 1, alignSelf: "stretch", backgroundColor: colors.espressoDivider },
  rowDivider: { height: 1, backgroundColor: colors.espressoDivider },
  value: { ...typography.kpi, ...tabularNums, color: colors.onEspresso },
  pobValue: { color: colors.espressoGold },
  label: { ...typography.caption, color: colors.onEspressoMuted },
  sub: { ...typography.micro, color: colors.onEspressoMuted },
});
