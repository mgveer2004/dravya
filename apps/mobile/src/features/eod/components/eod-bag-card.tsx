import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { EodBagView } from "../screen-model";
import { EmptyLine, EodCard } from "./eod-ui";

/** Samples handed out per product, then the day's POB rupees by Dispensing Doctors and Chemists. */
export function EodBagCard({ bag }: { bag: EodBagView }) {
  return (
    <EodCard title="Bag & Order Rollup" icon="bag-handle-outline">
      <Text style={styles.subhead}>Samples Given</Text>
      {bag.samplesEmpty ? <EmptyLine message={bag.samplesEmpty} /> : null}
      {bag.samples.length > 0 ? (
        <View style={styles.list}>
          {bag.samples.map((line, index) => (
            <View
              key={line.id}
              style={[styles.row, index === bag.samples.length - 1 && styles.rowLast]}
              accessible
              accessibilityLabel={`${line.name}: ${line.unitsText}`}
            >
              <Text style={styles.name}>{line.name}</Text>
              <Text style={styles.amount} maxFontSizeMultiplier={fontScale.kpi}>
                {line.unitsText}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {bag.samplesTotal ? <Text style={styles.total}>Total · {bag.samplesTotal}</Text> : null}

      <View style={styles.separator} />

      <Text style={styles.subhead}>POB Collected (₹)</Text>
      {bag.pobEmpty ? <EmptyLine message={bag.pobEmpty} /> : null}
      {bag.pob ? (
        <View style={styles.list}>
          <PobRow label="Dispensing Doctors" value={bag.pob.doctorsText} />
          <PobRow label="Chemists" value={bag.pob.chemistsText} />
          <PobRow label="Total POB" value={bag.pob.totalText} strong />
        </View>
      ) : null}
    </EodCard>
  );
}

function PobRow({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={[styles.row, strong && styles.rowStrong]} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={[styles.name, strong && styles.nameStrong]}>{label}</Text>
      <Text style={[styles.amount, strong && styles.amountStrong]} maxFontSizeMultiplier={fontScale.kpi}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  subhead: { ...typography.eyebrow, color: colors.goldText },
  list: { borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, paddingHorizontal: spacing.sm },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    minHeight: 44,
    paddingVertical: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  rowLast: { borderBottomWidth: 0 },
  rowStrong: { borderBottomWidth: 0 },
  name: { ...typography.body, color: colors.text, flexShrink: 1, minWidth: 0 },
  nameStrong: { ...typography.bodyStrong },
  amount: { ...typography.bodyStrong, ...tabularNums, color: colors.text, flexShrink: 0 },
  amountStrong: { ...typography.heading, ...tabularNums, color: colors.goldText },
  total: { ...typography.caption, color: colors.textSecondary },
  separator: { height: 1, backgroundColor: colors.hairlineWarm, marginVertical: spacing.xxs },
});
