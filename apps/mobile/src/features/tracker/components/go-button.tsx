import Ionicons from "@expo/vector-icons/Ionicons";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";

type Props = {
  /** Spoken target, e.g. "Dr. Vikram Rao". */
  targetLabel: string;
  onPress: () => unknown;
  disabled?: boolean;
  busy?: boolean;
  label?: string;
};

/** Compact deep-emerald `GO` (40px tall + hit slop = 44px). Warm stone when switching is locked. */
export function GoButton({ targetLabel, onPress, disabled = false, busy = false, label = "GO" }: Props) {
  const press = useSinglePress(onPress);
  const inactive = disabled || busy;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${targetLabel}`}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      hitSlop={4}
      onPress={press}
      style={[styles.button, disabled && styles.disabled]}
      pressedStyle={styles.pressed}
    >
      <View style={styles.row}>
        {busy ? (
          <ActivityIndicator size="small" color={colors.field.onPrimary} />
        ) : (
          <Ionicons name="navigate" size={14} color={disabled ? colors.field.onDisabled : colors.field.onPrimary} />
        )}
        <Text style={[styles.label, disabled && styles.labelDisabled]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {label}
        </Text>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  button: {
    height: 40,
    minWidth: 64,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.field.primary,
  },
  pressed: { backgroundColor: colors.field.primaryPressed },
  disabled: { backgroundColor: colors.field.disabled },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.xxs },
  label: { ...typography.label, fontWeight: "700", letterSpacing: 0.4, color: colors.field.onPrimary },
  labelDisabled: { color: colors.field.onDisabled },
});
