import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { EodVisitCard } from "../screen-model";
import { EmptyLine, EodCard, ToneBadge } from "./eod-ui";

type EodVisitListProps = {
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
  visits: readonly EodVisitCard[];
  empty: string | null;
  /** Adds a `View Questionnaire` row to every card that carries filled answers. */
  onPressQuestionnaire?: (visit: EodVisitCard) => void;
};

/** Oldest-first recap cards: name, Micro-Area, IST time, outcome, plain-English summary and the MR's own note. */
export function EodVisitList({ title, icon, visits, empty, onPressQuestionnaire }: EodVisitListProps) {
  return (
    <EodCard title={title} icon={icon} count={visits.length}>
      {empty ? <EmptyLine message={empty} /> : null}
      {visits.map((visit) => (
        <VisitRecap key={visit.id} visit={visit} onPressQuestionnaire={onPressQuestionnaire} />
      ))}
    </EodCard>
  );
}

function VisitRecap({ visit, onPressQuestionnaire }: { visit: EodVisitCard; onPressQuestionnaire: ((visit: EodVisitCard) => void) | undefined }) {
  const badge = visit.statusBadge ?? null;
  const answers = visit.profiling?.length ?? 0;
  return (
    <View style={[styles.visit, badge?.tone === "error" && styles.visitExcluded]}>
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
      {badge ? <ToneBadge label={badge.label} tone={badge.tone} /> : null}
      <Text style={styles.summary}>{visit.summary}</Text>
      {visit.note ? (
        <View style={styles.note}>
          <Text style={styles.noteText}>
            <Text style={styles.noteLabel}>Note: </Text>
            {visit.note}
          </Text>
        </View>
      ) : null}
      {onPressQuestionnaire && answers > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`View questionnaire for ${visit.name}, ${answers} ${answers === 1 ? "answer" : "answers"}`}
          onPress={() => onPressQuestionnaire(visit)}
          style={({ pressed }) => [styles.questionnaire, pressed && styles.questionnairePressed]}
        >
          <Ionicons name="clipboard-outline" size={16} color={colors.goldText} />
          <Text style={styles.questionnaireText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {`View Questionnaire (${answers} ${answers === 1 ? "answer" : "answers"})`}
          </Text>
          <Ionicons name="chevron-forward" size={16} color={colors.goldText} />
        </Pressable>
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
  visitExcluded: { borderColor: colors.status.error.border, borderLeftWidth: 3, borderLeftColor: colors.status.error.fg },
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
  questionnaire: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    marginTop: spacing.xxs,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.hairlineWarm,
  },
  questionnairePressed: { opacity: 0.6 },
  questionnaireText: { ...typography.bodyStrong, ...tabularNums, color: colors.goldText, flex: 1, minWidth: 0 },
});
