import { ActivityIndicator, Pressable, StyleSheet, Text, View, type PressableProps } from "react-native";
import { colors, radii, spacing, touchTarget, typography } from "../theme/tokens";

type Variant = "primary" | "secondary" | "link";

type ButtonProps = Omit<PressableProps, "children" | "style"> & {
  label: string;
  variant?: Variant;
  loading?: boolean;
};

export function Button({ label, variant = "primary", loading = false, disabled, ...rest }: ButtonProps) {
  const inactive = disabled === true || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      hitSlop={variant === "link" ? 8 : undefined}
      style={({ pressed }) => [
        styles.base,
        variant === "primary" && styles.primary,
        variant === "primary" && pressed && styles.primaryPressed,
        variant === "secondary" && styles.secondary,
        variant === "secondary" && pressed && styles.secondaryPressed,
        variant === "link" && styles.link,
        inactive && variant !== "link" && styles.disabled,
      ]}
      {...rest}
    >
      <View style={styles.row}>
        {loading ? <ActivityIndicator color={variant === "primary" ? colors.onBrand : colors.brand} /> : null}
        <Text
          style={[
            styles.label,
            variant === "primary" && styles.primaryLabel,
            variant === "secondary" && styles.secondaryLabel,
            variant === "link" && styles.linkLabel,
            inactive && variant === "primary" && styles.disabledLabel,
            inactive && variant === "link" && styles.linkDisabled,
          ]}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: touchTarget.comfortable,
    borderRadius: radii.md,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  primary: { backgroundColor: colors.brand },
  primaryPressed: { backgroundColor: colors.brandPressed },
  secondary: { backgroundColor: colors.surface, borderWidth: 2, borderColor: colors.brand },
  secondaryPressed: { backgroundColor: colors.brandTint },
  link: { minHeight: touchTarget.min, paddingHorizontal: spacing.xs, alignSelf: "center" },
  disabled: { backgroundColor: colors.disabled, borderColor: colors.disabled },
  label: { ...typography.button, textAlign: "center" },
  primaryLabel: { color: colors.onBrand },
  secondaryLabel: { color: colors.brand },
  linkLabel: { color: colors.brand, textDecorationLine: "underline" },
  disabledLabel: { color: colors.disabledText },
  linkDisabled: { color: colors.disabled },
});
