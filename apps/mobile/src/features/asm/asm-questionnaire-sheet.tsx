import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { SheetModal } from "../../components/sheet-modal";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../theme/tokens";
import { ToneBadge } from "../eod/components/eod-ui";
import type { EodVisitCard } from "../eod/screen-model";

type AsmQuestionnaireSheetProps = {
  visible: boolean;
  /** The tapped doctor card; everything shown is already on it (no request). */
  visit: EodVisitCard | null;
  onClose: () => void;
};

/** Read-only view of one doctor visit: the recap and private note, then the MR's filled profiling answers. */
export function AsmQuestionnaireSheet({ visible, visit, onClose }: AsmQuestionnaireSheetProps) {
  const answers = visit?.profiling ?? [];
  const subtitle = visit ? [visit.microArea, visit.time].filter(Boolean).join(" · ") : "";
  return (
    <SheetModal visible={visible} title={visit?.name ?? "Questionnaire"} onClose={onClose} expand>
      {visit ? (
        <>
          <View style={styles.head}>
            {subtitle ? (
              <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {subtitle}
              </Text>
            ) : null}
            <View style={styles.badges}>
              <ToneBadge label={visit.outcome.label} tone={visit.outcome.tone} />
              {visit.statusBadge ? <ToneBadge label={visit.statusBadge.label} tone={visit.statusBadge.tone} /> : null}
            </View>
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollBody} nestedScrollEnabled showsVerticalScrollIndicator={false}>
            <View style={styles.recap}>
              <Text style={styles.eyebrow} maxFontSizeMultiplier={fontScale.header}>
                Visit Summary
              </Text>
              <Text style={styles.summary}>{visit.summary}</Text>
              {visit.note ? (
                <View style={styles.note} accessibilityLabel={`MR Note: ${visit.note}`}>
                  <Text style={styles.noteLabel} maxFontSizeMultiplier={fontScale.header}>
                    MR Note
                  </Text>
                  <Text style={styles.noteText}>{visit.note}</Text>
                </View>
              ) : null}
            </View>
            <Text style={styles.eyebrow} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
              {`Filled Questionnaire · ${answers.length} ${answers.length === 1 ? "answer" : "answers"}`}
            </Text>
            {answers.map((item, index) => (
              <View
                key={`${item.questionCode}:${index}`}
                style={styles.qa}
                accessible
                accessibilityLabel={`Question ${index + 1}: ${item.question}. Answer: ${item.answer}`}
              >
                <View style={styles.qaTop}>
                  <View style={styles.number}>
                    <Text style={styles.numberText} maxFontSizeMultiplier={fontScale.header}>
                      {index + 1}
                    </Text>
                  </View>
                  <View style={styles.codeChip}>
                    <Text style={styles.codeText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                      {item.questionCode}
                    </Text>
                  </View>
                </View>
                <Text style={styles.question}>{item.question}</Text>
                <Text style={styles.answer}>{item.answer}</Text>
              </View>
            ))}
          </ScrollView>
        </>
      ) : null}
      <Button label="Close" variant="secondary" onPress={onClose} />
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  head: { gap: spacing.xs, marginTop: -spacing.xs },
  subtitle: { ...typography.body, ...tabularNums, color: colors.textSecondary },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  scroll: { flexGrow: 0, flexShrink: 1 },
  scrollBody: { gap: spacing.sm, paddingBottom: spacing.xxs },
  recap: {
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.hairlineWarm,
    backgroundColor: colors.porcelain,
  },
  eyebrow: { ...typography.eyebrow, color: colors.goldText },
  summary: { ...typography.body, color: colors.text, lineHeight: 21 },
  note: {
    gap: spacing.xxs,
    padding: spacing.sm,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.status.info.border,
    backgroundColor: colors.status.info.bg,
  },
  noteLabel: { ...typography.label, color: colors.status.info.fg },
  noteText: { ...typography.body, color: colors.text },
  qa: {
    gap: spacing.xxs,
    padding: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    backgroundColor: colors.surface,
  },
  qaTop: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  number: {
    minWidth: 24,
    height: 24,
    paddingHorizontal: spacing.xxs,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  numberText: { ...typography.label, ...tabularNums, color: colors.goldText },
  codeChip: {
    flexShrink: 1,
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.sectionSheet,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  codeText: { ...typography.micro, ...tabularNums, color: colors.textSecondary },
  question: { ...typography.body, color: colors.textSecondary },
  answer: { ...typography.bodyStrong, color: colors.text },
});
