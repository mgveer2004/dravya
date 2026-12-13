import Ionicons from "@expo/vector-icons/Ionicons";
import { EOD_NOTE_MAX_LENGTH } from "@dravya/shared";
import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import { TRACKER_COPY, validateEodNote } from "../view-models";

type Props = { value: string; onChange: (value: string) => void; editable: boolean };

/** Mandatory end-of-day note for the ASM, with a live `n / 5 characters minimum` counter that turns emerald when ready. */
export function EodNoteField({ value, onChange, editable }: Props) {
  const [focused, setFocused] = useState(false);
  const check = validateEodNote(value);

  return (
    <View style={styles.wrapper}>
      <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
        {TRACKER_COPY.eodNoteLabel}
      </Text>
      <TextInput
        accessibilityLabel={TRACKER_COPY.eodNoteLabel}
        accessibilityHint={check.helperText}
        value={value}
        onChangeText={onChange}
        editable={editable}
        multiline
        textAlignVertical="top"
        maxLength={EOD_NOTE_MAX_LENGTH}
        placeholder={TRACKER_COPY.eodNotePlaceholder}
        placeholderTextColor={colors.placeholder}
        selectionColor={colors.field.primary}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[styles.input, focused && styles.focused]}
      />
      <View style={styles.counter} accessibilityLiveRegion="polite">
        {check.isValid ? <Ionicons name="checkmark-circle" size={14} color={colors.field.primary} /> : null}
        <Text style={[styles.counterText, check.isValid && styles.counterReady]} maxFontSizeMultiplier={fontScale.header}>
          {check.helperText}
        </Text>
      </View>
      <Text style={styles.caption}>{TRACKER_COPY.eodNoteCaption}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.xs },
  label: { ...typography.label, color: colors.textSecondary },
  input: {
    ...typography.body,
    minHeight: 96,
    maxHeight: 160,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.borderInput,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  focused: { borderWidth: 1.5, borderColor: colors.field.primary },
  counter: { flexDirection: "row", alignItems: "center", gap: spacing.xxs },
  counterText: { ...typography.label, ...tabularNums, color: colors.textMuted },
  counterReady: { color: colors.field.primary },
  caption: { ...typography.caption, color: colors.textSecondary },
});
