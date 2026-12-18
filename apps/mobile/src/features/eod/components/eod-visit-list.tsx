import type Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { EodVisitCard } from "../screen-model";
import { EmptyLine, EodCard, ToneBadge } from "./eod-ui";

type EodVisitListProps = {
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
  visits: readonly EodVisitCard[];
  empty: string | null;
};

/** Oldest-first recap cards: name, Micro-Area, IST time, outcome, plain-English summary and the MR's own note. */
export function EodVisitList({ title, icon, visits, empty }: EodVisitListProps) {
  return (
    <EodCard title={title} icon={icon} count={visits.length}>
      {empty ? <EmptyLine message={empty} /> : null}
      {visits.map((visit) => (
        <VisitRecap key={visit.id} visit={visit} />
      ))}
    </EodCard>
  );
}

function VisitRecap({ visit }: { visit: EodVisitCard }) {
  return (
    <View style={styles.visit}>
      <View style={styles.top}>
        <View style={styles.titles}>
          <Text style={styles.name}>{visit.name}</Text>
          {visit.microArea ? <Text style={styles.area}>{visit.microArea}</Text> : null}
        </View>
        <View style={styles.meta}>
          <Text style={styles.time} maxFontSizeMultiplier={fontScale.header}>
            {visit.time}
          </Text>
          <ToneBadge label={visit.outcome.label} tone={visit.outcome.tone} />
        </View>
      </View>
      <Text style={styles.summary}>{visit.summary}</Text>
      {visit.note ? (
        <View style={styles.note}>
          <Text style={styles.noteText}>
            <Text style={styles.noteLabel}>Note: </Text>
            {visit.note}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  visit: {
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.hairlineWarm,
    backgroundColor: colors.porcelain,
    padding: spacing.sm,
    gap: spacing.xs,
  },
  top: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  titles: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...typography.cardTitle, color: colors.text },
  area: { ...typography.caption, color: colors.textSecondary },
  meta: { alignItems: "flex-end", gap: spacing.xxs, flexShrink: 0 },
  time: { ...typography.label, ...tabularNums, color: colors.textSecondary },
  summary: { ...typography.body, color: colors.text, lineHeight: 21 },
  note: { backgroundColor: colors.status.info.bg, borderRadius: radii.sm, borderWidth: 1, borderColor: colors.status.info.border, padding: spacing.xs },
  noteLabel: { ...typography.bodyStrong, color: colors.status.info.fg },
  noteText: { ...typography.body, color: colors.text },
});
