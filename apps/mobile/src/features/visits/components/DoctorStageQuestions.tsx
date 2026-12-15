import {
  NOT_OBSERVED_OPTION_CODE,
  OTHER_OPTION_CODE,
  OTHER_TEXT_MAX_LENGTH,
  PROFILING_VISIT_STAGE_MAX,
  toCompetitorPresetOptionCode,
} from "@dravya/shared";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { TextField } from "../../../components/text-field";
import { colors, fontScale, radii, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import type { StageAnswerDraft } from "../doctor-form-model";
import { answerErrorKey, blankAnswer, withSelectedOption } from "../doctor-form-model";
import { questionsForStage, visitStageTitle } from "../execution-engine";
import { DISPUTE_REASON_OPTIONS, SOURCE_TAG_OPTIONS } from "./visit-form-options";
import {
  ChoiceChips,
  FieldError,
  VISIT_CARD_BORDER,
  VISIT_DIVIDER,
  VISIT_INSET_BG,
  VISIT_MUTED_SLATE,
  VISIT_SELECTED_BG,
} from "./visit-form-ui";

const VISIT_9_CHOICES = [
  { value: "CONFIRM", label: "Confirm Visit 1–8 summary" },
  { value: "DISPUTE", label: "Dispute — flag for Area Sales Manager" },
] as const;

type DisplayOption = { code: string; label: string; hint: string | null };

type Props = {
  visitStage: number;
  brands: readonly string[];
  answers: Record<string, StageAnswerDraft>;
  onAnswer: (code: string, next: StageAnswerDraft) => void;
  hasWhatsappNumber: boolean;
  visit9Choice: "CONFIRM" | "DISPUTE" | null;
  visit9Reason: string;
  onVisit9Choice: (choice: "CONFIRM" | "DISPUTE" | null) => void;
  onVisit9Reason: (reason: string) => void;
  errors: Readonly<Record<string, string>>;
};

function extraPrompt(optionCode: string, allowsOtherText: boolean, optionalOtherTextPrompt: string | undefined): string | null {
  if (!optionCode || optionCode === NOT_OBSERVED_OPTION_CODE) return null;
  if (optionCode === "USED_TO_STOPPED") return "Reason (optional)";
  if (optionCode === OTHER_OPTION_CODE || allowsOtherText) return "Brand name *";
  if (optionalOtherTextPrompt) return optionalOtherTextPrompt;
  return null;
}

export function DoctorStageQuestions({
  visitStage,
  brands,
  answers,
  onAnswer,
  hasWhatsappNumber,
  visit9Choice,
  visit9Reason,
  onVisit9Choice,
  onVisit9Reason,
  errors,
}: Props) {
  if (visitStage > PROFILING_VISIT_STAGE_MAX) return null;
  const title = visitStageTitle(visitStage);
  const questions = questionsForStage(visitStage);

  const sourcePairs = [SOURCE_TAG_OPTIONS.slice(0, 2), SOURCE_TAG_OPTIONS.slice(2, 4)] as const;

  return (
    <View style={styles.box}>
      <View style={styles.stageBanner}>
        <Text style={styles.kicker} maxFontSizeMultiplier={fontScale.header}>
          {title ? `VISIT ${visitStage} OF 9 · ${title}` : `VISIT ${visitStage} OF 9`}
        </Text>
      </View>
      {errors.answers ? <FieldError message={errors.answers} /> : null}

      {questions.map((question, index) => {
        const current = answers[question.code] ?? blankAnswer();
        const presets: DisplayOption[] = question.usesDynamicCompetitorPresets
          ? brands.map((brand) => ({ code: toCompetitorPresetOptionCode(brand), label: brand, hint: null }))
          : [];
        const activeOptions: DisplayOption[] = [
          ...presets,
          ...question.options
            .filter((option) => option.code !== NOT_OBSERVED_OPTION_CODE)
            .map((option) => ({ code: option.code, label: option.label, hint: option.hint || null })),
        ];
        const notObservedOption = question.options.find((option) => option.code === NOT_OBSERVED_OPTION_CODE) ?? null;

        const chosen = question.options.find((option) => option.code === current.optionCode);
        const isNotObserved = current.optionCode === NOT_OBSERVED_OPTION_CODE;
        const showSource = current.optionCode.length > 0 && !isNotObserved;
        const textLabel = extraPrompt(current.optionCode, chosen?.allowsOtherText === true, question.optionalOtherTextPrompt);
        const showPhone = chosen?.capturesWhatsapp === true && !hasWhatsappNumber;
        const source = SOURCE_TAG_OPTIONS.find((option) => option.value === current.sourceTag)?.value ?? null;
        const answered = isNotObserved || (current.optionCode.length > 0 && source !== null);

        const optionError = errors[answerErrorKey(question.code, "option")] ?? null;
        const sourceError = errors[answerErrorKey(question.code, "sourceTag")] ?? null;

        return (
          <View key={question.code} style={styles.card}>
            <View style={styles.cardHeader}>
              <View style={styles.qBadge}>
                <Text style={styles.qBadgeText} maxFontSizeMultiplier={fontScale.header}>
                  {`Q${index + 1} of ${questions.length}`}
                </Text>
              </View>
              {answered ? (
                <View style={styles.answeredBadge}>
                  <Ionicons name="checkmark" size={13} color={colors.status.success.fg} />
                  <Text style={styles.answeredBadgeText} maxFontSizeMultiplier={fontScale.header}>
                    Answered
                  </Text>
                </View>
              ) : null}
            </View>

            <Text style={styles.prompt}>{question.prompt}</Text>

            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={question.prompt}
              style={[styles.radioGroup, optionError ? styles.radioGroupError : null]}
            >
              {activeOptions.map((opt, optIndex) => {
                const selected = current.optionCode === opt.code;
                return (
                  <Pressable
                    key={opt.code}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={opt.hint ? `${opt.label}. ${opt.hint}` : opt.label}
                    onPress={() => onAnswer(question.code, withSelectedOption(current, opt.code))}
                    style={({ pressed }) => [
                      styles.radioRow,
                      optIndex > 0 && styles.radioRowDivider,
                      selected && styles.radioRowSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={[styles.radioOuter, selected && styles.radioOuterSelected]}>
                      {selected ? <View style={styles.radioInner} /> : null}
                    </View>
                    <View style={styles.radioTextCol}>
                      <Text style={[styles.optionLabel, selected && styles.optionLabelSelected]}>{opt.label}</Text>
                      {opt.hint ? <Text style={styles.optionHint}>{opt.hint}</Text> : null}
                    </View>
                  </Pressable>
                );
              })}

              {notObservedOption ? (
                <>
                  <View style={styles.dashedWrap} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    <View style={styles.dashedLine} />
                  </View>
                  <Pressable
                    key={notObservedOption.code}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: isNotObserved }}
                    accessibilityLabel={
                      notObservedOption.hint ? `${notObservedOption.label}. ${notObservedOption.hint}` : notObservedOption.label
                    }
                    onPress={() => onAnswer(question.code, withSelectedOption(current, notObservedOption.code))}
                    style={({ pressed }) => [
                      styles.radioRow,
                      styles.notObservedRow,
                      isNotObserved && styles.radioRowSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={[styles.radioOuter, styles.radioOuterMuted, isNotObserved && styles.radioOuterSelected]}>
                      {isNotObserved ? <View style={styles.radioInner} /> : null}
                    </View>
                    <View style={styles.radioTextCol}>
                      <Text style={[styles.notObservedLabel, isNotObserved && styles.optionLabelSelected]}>
                        {notObservedOption.label}
                      </Text>
                      {notObservedOption.hint ? <Text style={styles.optionHint}>{notObservedOption.hint}</Text> : null}
                    </View>
                  </Pressable>
                </>
              ) : null}
            </View>
            {optionError ? <FieldError message={optionError} /> : null}

            {textLabel ? (
              <TextField
                label={textLabel}
                value={current.otherText}
                onChangeText={(otherText) =>
                  onAnswer(question.code, { ...current, otherText: otherText.slice(0, OTHER_TEXT_MAX_LENGTH) })
                }
                maxLength={OTHER_TEXT_MAX_LENGTH}
                placeholder={textLabel.replace(" *", "")}
                error={errors[answerErrorKey(question.code, "otherText")] ?? null}
              />
            ) : null}

            {showPhone ? (
              <TextField
                label="Doctor's WhatsApp Number (optional)"
                value={current.capturedWhatsappNumber}
                onChangeText={(capturedWhatsappNumber) => onAnswer(question.code, { ...current, capturedWhatsappNumber })}
                keyboardType="phone-pad"
                placeholder="10-digit mobile"
                autoCorrect={false}
                error={errors[answerErrorKey(question.code, "capturedWhatsappNumber")] ?? null}
              />
            ) : null}

            {showSource ? (
              <View style={[styles.sourceStrip, sourceError ? styles.sourceStripError : null]}>
                <Text style={styles.sourceLabel} maxFontSizeMultiplier={fontScale.header}>
                  How do you know? *
                </Text>
                <View style={styles.sourceGrid} accessibilityRole="radiogroup" accessibilityLabel="How do you know?">
                  {sourcePairs.map((pair, pairIdx) => (
                    <View key={pairIdx} style={styles.sourceRow}>
                      {pair.map((item) => {
                        const selected = source === item.value;
                        return (
                          <Pressable
                            key={item.value}
                            accessibilityRole="radio"
                            accessibilityState={{ selected }}
                            accessibilityLabel={item.label}
                            onPress={() => onAnswer(question.code, { ...current, sourceTag: item.value })}
                            style={({ pressed }) => [styles.sourceChip, selected && styles.sourceChipOn, pressed && styles.pressed]}
                          >
                            <Text
                              style={[styles.sourceChipText, selected && styles.sourceChipTextOn]}
                              maxFontSizeMultiplier={fontScale.header}
                              numberOfLines={1}
                              adjustsFontSizeToFit
                              minimumFontScale={0.85}
                            >
                              {item.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  ))}
                </View>
                {sourceError ? <FieldError message={sourceError} /> : null}
              </View>
            ) : null}
          </View>
        );
      })}

      {visitStage === PROFILING_VISIT_STAGE_MAX ? (
        <View style={styles.confirm}>
          <Text style={styles.prompt}>Visit 1–8 summary</Text>
          <ChoiceChips
            label="Optional confirmation"
            options={VISIT_9_CHOICES}
            value={visit9Choice}
            allowClear
            onChange={onVisit9Choice}
            error={errors.visit9 ?? null}
          />
          {visit9Choice === "DISPUTE" ? (
            <View style={styles.dispute}>
              <ChoiceChips
                label="Short reason"
                options={DISPUTE_REASON_OPTIONS.map((reason) => ({ value: reason, label: reason }))}
                value={DISPUTE_REASON_OPTIONS.find((reason) => reason === visit9Reason) ?? null}
                onChange={(reason) => {
                  if (reason) onVisit9Reason(reason);
                }}
              />
              <TextField
                label="Dispute reason *"
                value={visit9Reason}
                onChangeText={(reason) => onVisit9Reason(reason.slice(0, OTHER_TEXT_MAX_LENGTH))}
                maxLength={OTHER_TEXT_MAX_LENGTH}
                placeholder="What should the Area Sales Manager check?"
                error={errors.visit9 ?? null}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 12 },
  stageBanner: { paddingHorizontal: 2 },
  kicker: { ...typography.eyebrow, color: colors.field.primary, letterSpacing: 0.6 },
  card: {
    gap: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: VISIT_CARD_BORDER,
    backgroundColor: colors.surface,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.xs,
  },
  qBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
    backgroundColor: "#EEF2F0",
  },
  qBadgeText: {
    ...typography.micro,
    ...tabularNums,
    color: colors.field.primary,
  },
  answeredBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.status.success.bg,
    borderWidth: 1,
    borderColor: colors.status.success.border,
  },
  answeredBadgeText: {
    ...typography.micro,
    color: colors.status.success.fg,
  },
  prompt: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: "600",
    color: colors.text,
  },

  /* Grouped two-tier radio list */
  radioGroup: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: VISIT_CARD_BORDER,
    backgroundColor: colors.surface,
    overflow: "hidden",
  },
  radioGroupError: {
    borderColor: colors.status.error.fg,
  },
  radioRow: {
    minHeight: touchTarget.min,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderLeftWidth: 3,
    borderLeftColor: "transparent",
    backgroundColor: colors.surface,
  },
  radioRowDivider: {
    borderTopWidth: 1,
    borderTopColor: VISIT_DIVIDER,
  },
  radioRowSelected: {
    backgroundColor: VISIT_SELECTED_BG,
    borderLeftColor: colors.field.primary,
  },
  notObservedRow: {
    backgroundColor: "#FAFBF9",
  },
  dashedWrap: {
    height: 1,
    overflow: "hidden",
    marginHorizontal: 10,
  },
  dashedLine: {
    height: 2,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderStyle: "dashed",
  },
  radioOuter: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: "#CBD5E1",
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
  radioOuterMuted: {
    borderColor: "#CBD5E1",
  },
  radioOuterSelected: {
    borderColor: colors.field.primary,
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.field.primary,
  },
  radioTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  optionLabel: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "600",
    color: colors.text,
  },
  notObservedLabel: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "500",
    color: "#475569",
  },
  optionLabelSelected: {
    fontWeight: "600",
    color: colors.field.primary,
  },
  optionHint: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "400",
    color: VISIT_MUTED_SLATE,
  },

  /* Connected Source-Tag Sub-Strip (2x2 grid) */
  sourceStrip: {
    backgroundColor: VISIT_INSET_BG,
    borderRadius: 12,
    padding: 10,
    gap: 8,
    borderWidth: 1,
    borderColor: "#D4E8DF",
  },
  sourceStripError: {
    borderColor: colors.status.error.fg,
  },
  sourceLabel: {
    ...typography.label,
    color: colors.field.primary,
  },
  sourceGrid: {
    gap: 8,
  },
  sourceRow: {
    flexDirection: "row",
    gap: 8,
  },
  sourceChip: {
    flex: 1,
    minWidth: 0,
    minHeight: touchTarget.min,
    paddingHorizontal: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#D4E2DC",
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  sourceChipOn: {
    backgroundColor: colors.field.primary,
    borderColor: colors.field.primary,
  },
  sourceChipText: {
    ...typography.label,
    color: "#334155",
    textAlign: "center",
  },
  sourceChipTextOn: {
    color: colors.field.onPrimary,
  },
  pressed: { opacity: 0.85 },

  confirm: {
    gap: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.field.primaryTintBorder,
    backgroundColor: VISIT_SELECTED_BG,
  },
  dispute: { gap: spacing.sm },
});
