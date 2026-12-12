import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, typography } from "../theme/tokens";

type Props<T extends string> = {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T | null) => void;
  /** Optional fields let the MR tap the active chip again to clear it. */
  allowClear?: boolean;
  /** Quiet one-line hint under the chips. */
  helper?: string;
  error?: string | null;
};

/** Wrapping single-choice chips for short option lists (Gender, Qualification, OPD window). 36px pill + 4px hit slop = 44px. */
export function ChipSelect<T extends string>({ label, options, value, onChange, allowClear = true, helper, error }: Props<T>) {
  return (
    <View style={styles.wrapper}>
      <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={option.label}
              hitSlop={4}
              onPress={() => onChange(selected && allowClear ? null : option.value)}
              style={({ pressed }) => [styles.chip, selected && styles.chipActive, error ? styles.chipError : null, pressed && styles.pressed]}
            >
              <Text style={[styles.chipLabel, selected && styles.chipLabelActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {helper && !error ? <Text style={styles.helper}>{helper}</Text> : null}
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.xs },
  label: { ...typography.label, color: colors.textSecondary },
  row: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  chip: {
    height: 36,
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  chipActive: { backgroundColor: colors.tabActivePill, borderColor: colors.goldBorder },
  chipError: { borderColor: colors.danger },
  pressed: { opacity: 0.85 },
  chipLabel: { ...typography.label, color: colors.textSecondary },
  chipLabelActive: { color: colors.goldText },
  helper: { ...typography.caption, color: colors.textMuted },
  error: { ...typography.caption, color: colors.danger },
});
