import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";

/** Compact emerald-tinted `+ Add Stop` for sheet headers (36px tall + hit slop = 44px). */
export function AddStopButton({ onPress }: { onPress: () => void }) {
  const press = useSinglePress(onPress);
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel="Add Stop"
      accessibilityHint="Add a doctor or chemist from your areas"
      hitSlop={4}
      onPress={press}
      style={styles.button}
      pressedStyle={styles.pressed}
    >
      <Ionicons name="add" size={16} color={colors.field.primary} />
      <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        Add Stop
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  button: {
    height: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.field.primaryTint,
    borderWidth: 1,
    borderColor: colors.field.primaryTintBorder,
  },
  pressed: { backgroundColor: colors.field.primaryTintBorder },
  label: { ...typography.label, fontWeight: "700", color: colors.field.primary },
});
