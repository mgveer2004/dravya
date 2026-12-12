import Ionicons from "@expo/vector-icons/Ionicons";
import { ActivityIndicator, StyleSheet, Text, View, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { colors, fontScale, radii, sizes, spacing, typography } from "../theme/tokens";
import { PressableScale } from "./pressable-scale";

type Variant = "primary" | "secondary" | "link";

type ButtonProps = Omit<PressableProps, "children" | "style"> & {
  label: string;
  variant?: Variant;
  loading?: boolean;
  /** Optional trailing arrow-style icon (e.g. "arrow-forward" on Sign In). */
  trailingIcon?: keyof typeof Ionicons.glyphMap;
  /** Optional leading icon (outlined buttons use burnished gold). */
  leadingIcon?: keyof typeof Ionicons.glyphMap;
  /** Layout style for the outer hit area (e.g. `{ flex: 1 }` when buttons sit side by side). */
  containerStyle?: StyleProp<ViewStyle>;
};

/**
 * Primary: graphite `#23262F`, 50px, radius 14. Secondary: white outlined, 48px. Link: quiet gold text link.
 * Labels are always single-line so they can never break mid-word (e.g. "Refres / h").
 */
export function Button({ label, variant = "primary", loading = false, disabled, trailingIcon, leadingIcon, containerStyle, ...rest }: ButtonProps) {
  const inactive = disabled === true || loading;
  const primary = variant === "primary";
  const iconColor = primary ? colors.onAction : colors.goldText;

  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      hitSlop={variant === "link" ? 8 : undefined}
      containerStyle={containerStyle}
      style={[
        styles.base,
        primary && styles.primary,
        variant === "secondary" && styles.secondary,
        variant === "link" && styles.link,
        inactive && variant !== "link" && styles.inactive,
      ]}
      {...rest}
    >
      <View style={styles.row}>
        {loading ? <ActivityIndicator color={primary ? colors.onAction : colors.goldText} /> : null}
        {!loading && leadingIcon ? <Ionicons name={leadingIcon} size={18} color={iconColor} /> : null}
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={fontScale.header}
          style={[styles.label, primary && styles.primaryLabel, variant === "secondary" && styles.secondaryLabel, variant === "link" && styles.linkLabel, inactive && variant === "link" && styles.linkDisabled]}
        >
          {label}
        </Text>
        {!loading && trailingIcon ? <Ionicons name={trailingIcon} size={18} color={iconColor} /> : null}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    height: sizes.button,
    borderRadius: radii.md,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.xs, flexShrink: 1 },
  primary: { backgroundColor: colors.action },
  secondary: {
    height: sizes.buttonSecondary,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderInput,
  },
  link: { height: undefined, minHeight: 44, paddingHorizontal: spacing.xs, alignSelf: "center" },
  inactive: { opacity: 0.45 },
  label: { ...typography.button, textAlign: "center", flexShrink: 1 },
  primaryLabel: { color: colors.onAction },
  secondaryLabel: { ...typography.bodyStrong, color: colors.text },
  linkLabel: { ...typography.bodyStrong, color: colors.goldText },
  linkDisabled: { color: colors.textMuted },
});
