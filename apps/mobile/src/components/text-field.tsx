import Ionicons from "@expo/vector-icons/Ionicons";
import { forwardRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputInstance, type TextInputProps } from "react-native";
import { colors, fontScale, radii, sizes, spacing, touchTarget, typography } from "../theme/tokens";

type TextFieldProps = Omit<TextInputProps, "style"> & {
  label: string;
  /** Renders a show / hide eye toggle (44x44 hit area) and masks the value by default. */
  password?: boolean;
  error?: string | null;
};

export const TextField = forwardRef<TextInputInstance, TextFieldProps>(function TextField(
  { label, password = false, error, onFocus, onBlur, ...inputProps },
  ref,
) {
  const [revealed, setRevealed] = useState(false);
  const [focused, setFocused] = useState(false);

  return (
    <View style={styles.wrapper}>
      <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
      <View style={[styles.inputRow, focused && styles.focused, error ? styles.errored : null]}>
        <TextInput
          ref={ref}
          accessibilityLabel={label}
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.goldFocus}
          style={styles.input}
          secureTextEntry={password && !revealed}
          autoCorrect={false}
          {...inputProps}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
        />
        {password ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={revealed ? `Hide ${label}` : `Show ${label}`}
            onPress={() => setRevealed((v) => !v)}
            style={styles.eye}
          >
            <Ionicons name={revealed ? "eye-off-outline" : "eye-outline"} size={22} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: { gap: spacing.xs },
  label: { ...typography.label, color: colors.textSecondary },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    height: sizes.input,
    borderWidth: 1,
    borderColor: colors.borderInput,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  focused: { borderWidth: 1.5, borderColor: colors.goldFocus },
  errored: { borderColor: colors.status.error.fg },
  input: {
    flex: 1,
    ...typography.body,
    color: colors.text,
    paddingHorizontal: spacing.md,
    paddingVertical: 0,
    height: "100%",
  },
  eye: {
    width: touchTarget.min,
    height: touchTarget.min,
    alignItems: "center",
    justifyContent: "center",
  },
  error: { ...typography.caption, color: colors.status.error.fg },
});
