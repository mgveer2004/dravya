import Ionicons from "@expo/vector-icons/Ionicons";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import type { FacilityType } from "@dravya/shared";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import { PIN_MODE_COPY } from "../add-entity";

const MODES: readonly { value: FacilityType; icon: keyof typeof MaterialCommunityIcons.glyphMap; title: string; copy: string }[] = [
  { value: "FRONT_DOOR", icon: "stethoscope", ...PIN_MODE_COPY.FRONT_DOOR },
  { value: "MAIN_GATE", icon: "office-building-outline", ...PIN_MODE_COPY.MAIN_GATE },
];

type Props = { value: FacilityType | null; onChange: (value: FacilityType) => void; error?: string | null };

/** Pin Mode selector for Add Doctor Section 4: plain-language copy only (geofence thresholds stay internal). */
export function PinModeCards({ value, onChange, error }: Props) {
  return (
    <View style={styles.wrapper}>
      <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
        Pin mode*
      </Text>
      <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel="Pin mode">
        {MODES.map((mode) => {
          const selected = mode.value === value;
          return (
            <Pressable
              key={mode.value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={`${mode.title}. ${mode.copy}`}
              onPress={() => onChange(mode.value)}
              style={({ pressed }) => [styles.card, selected && styles.cardActive, error ? styles.cardError : null, pressed && styles.pressed]}
            >
              <View style={[styles.icon, selected && styles.iconActive]}>
                <MaterialCommunityIcons name={mode.icon} size={18} color={selected ? colors.goldText : colors.textSecondary} />
              </View>
              <View style={styles.text}>
                <Text style={[styles.title, selected && styles.titleActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                  {mode.title}
                </Text>
                <Text style={styles.copy}>{mode.copy}</Text>
              </View>
              <Ionicons name={selected ? "radio-button-on" : "radio-button-off"} size={20} color={selected ? colors.goldText : colors.textMuted} />
            </Pressable>
          );
        })}
      </View>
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
  list: { gap: spacing.xs },
  card: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    minHeight: 44,
    padding: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  cardActive: { backgroundColor: colors.surfaceTint, borderColor: colors.goldBorder },
  cardError: { borderColor: colors.danger },
  pressed: { opacity: 0.9 },
  icon: { width: 32, height: 32, borderRadius: radii.pill, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceMuted },
  iconActive: { backgroundColor: colors.tabActivePill },
  text: { flex: 1, gap: 2 },
  title: { ...typography.cardTitle, color: colors.text },
  titleActive: { color: colors.goldText },
  copy: { ...typography.caption, color: colors.textSecondary },
  error: { ...typography.caption, color: colors.danger },
});
