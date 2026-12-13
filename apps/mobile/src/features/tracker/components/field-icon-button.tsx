import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, radii, sizes } from "../../../theme/tokens";

type Props = {
  icon: keyof typeof Ionicons.glyphMap;
  /** Spoken name (`Directions`, `Divert stop`). */
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** Emerald icon for the forward action (Directions); bronze otherwise. */
  emphasis?: boolean;
};

/** Square champagne icon action, the same height as the field button beside it. */
export function FieldIconButton({ icon, label, onPress, disabled = false, emphasis = false }: Props) {
  const press = useSinglePress(onPress);
  const tint = disabled ? colors.field.onDisabled : emphasis ? colors.field.primary : colors.field.bronze;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={press}
      style={[styles.button, disabled && styles.disabled]}
      pressedStyle={styles.pressed}
    >
      <Ionicons name={icon} size={22} color={tint} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  button: {
    width: sizes.button,
    height: sizes.button,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.field.control,
    borderWidth: 1,
    borderColor: colors.field.controlBorder,
  },
  pressed: { backgroundColor: colors.field.controlBorder },
  disabled: { backgroundColor: colors.field.disabled, borderColor: colors.field.disabled },
});
