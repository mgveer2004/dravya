import Ionicons from "@expo/vector-icons/Ionicons";
import { ActivityIndicator, StyleSheet, Text, View, type PressableProps, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { colors, fontScale, radii, sizes, spacing, typography } from "../theme/tokens";
import { PressableScale } from "./pressable-scale";

/**
 * `field` / `danger` / `dangerOutline` / `tint` are the Dravya Field Palette used on Live Route: deep heritage emerald
 * primary actions, crimson End Route, and the warm champagne secondary.
 */
type Variant = "primary" | "secondary" | "link" | "field" | "danger" | "dangerOutline" | "tint";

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
  /** Tighter side padding for a flex button sharing its row with icon buttons. */
  dense?: boolean;
};

type VariantLook = { surface: ViewStyle | null; pressed?: ViewStyle; disabled?: ViewStyle; label: TextStyle; disabledLabel?: TextStyle; icon: string; disabledIcon?: string };

const fieldDisabled: ViewStyle = { backgroundColor: colors.field.disabled, borderColor: colors.field.disabled };

const LOOKS: Record<Variant, VariantLook> = {
  primary: { surface: { backgroundColor: colors.action }, label: { color: colors.onAction }, icon: colors.onAction },
  secondary: {
    surface: { height: sizes.buttonSecondary, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderInput },
    label: { ...typography.bodyStrong, color: colors.text },
    icon: colors.goldText,
  },
  link: { surface: null, label: { ...typography.bodyStrong, color: colors.goldText }, disabledLabel: { color: colors.textMuted }, icon: colors.goldText },
  field: {
    surface: { backgroundColor: colors.field.primary, borderWidth: 1, borderColor: colors.field.primary },
    pressed: { backgroundColor: colors.field.primaryPressed, borderColor: colors.field.primaryPressed },
    disabled: fieldDisabled,
    label: { color: colors.field.onPrimary },
    disabledLabel: { color: colors.field.onDisabled },
    icon: colors.field.onPrimary,
    disabledIcon: colors.field.onDisabled,
  },
  danger: {
    surface: { backgroundColor: colors.field.danger, borderWidth: 1, borderColor: colors.field.danger },
    disabled: fieldDisabled,
    label: { color: colors.field.onDanger },
    disabledLabel: { color: colors.field.onDisabled },
    icon: colors.field.onDanger,
    disabledIcon: colors.field.onDisabled,
  },
  dangerOutline: {
    surface: { height: sizes.buttonSecondary, backgroundColor: colors.field.dangerTint, borderWidth: 1, borderColor: colors.field.dangerBorder },
    disabled: fieldDisabled,
    label: { ...typography.bodyStrong, color: colors.field.danger },
    disabledLabel: { color: colors.field.onDisabled },
    icon: colors.field.danger,
    disabledIcon: colors.field.onDisabled,
  },
  tint: {
    surface: { height: sizes.buttonSecondary, backgroundColor: colors.field.control, borderWidth: 1, borderColor: colors.field.controlBorder },
    disabled: fieldDisabled,
    label: { ...typography.bodyStrong, color: colors.field.bronze },
    disabledLabel: { color: colors.field.onDisabled },
    icon: colors.field.bronze,
    disabledIcon: colors.field.onDisabled,
  },
};

/**
 * Primary: graphite `#23262F`, 50px, radius 14. Secondary: white outlined, 48px. Link: quiet gold text link. Field
 * variants keep a solid warm-stone disabled state instead of fading, so they stay legible in bright sunlight.
 * Labels are always single-line so they can never break mid-word (e.g. "Refres / h").
 */
export function Button({ label, variant = "primary", loading = false, disabled, trailingIcon, leadingIcon, containerStyle, dense = false, ...rest }: ButtonProps) {
  const inactive = disabled === true || loading;
  const look = LOOKS[variant];
  // A loading field button keeps its colour (with the spinner); only a truly disabled one turns warm stone.
  const solidDisabled = disabled === true && look.disabled !== undefined;
  const faded = inactive && look.disabled === undefined && variant !== "link";
  const mutedLabel = solidDisabled || (variant === "link" && inactive);
  const iconColor = solidDisabled && look.disabledIcon ? look.disabledIcon : look.icon;

  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      hitSlop={variant === "link" ? 8 : undefined}
      containerStyle={containerStyle}
      style={[styles.base, dense && styles.dense, look.surface, variant === "link" && styles.link, solidDisabled && look.disabled, faded && styles.inactive]}
      pressedStyle={look.pressed}
      {...rest}
    >
      <View style={styles.row}>
        {loading ? <ActivityIndicator color={iconColor} /> : null}
        {!loading && leadingIcon ? <Ionicons name={leadingIcon} size={18} color={iconColor} /> : null}
        <Text numberOfLines={1} maxFontSizeMultiplier={fontScale.header} style={[styles.label, look.label, mutedLabel && look.disabledLabel]}>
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
  dense: { paddingHorizontal: spacing.sm },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.xs, flexShrink: 1 },
  link: { height: undefined, minHeight: 44, paddingHorizontal: spacing.xs, alignSelf: "center" },
  inactive: { opacity: 0.45 },
  label: { ...typography.button, textAlign: "center", flexShrink: 1 },
});
