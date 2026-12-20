import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, typography } from "../../theme/tokens";

type FilterPillsProps<T extends string> = {
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
};

/** Equal-width segmented filter used by the ASM team list screens (Active MRs, Visits Met). */
export function FilterPills<T extends string>({ value, options, onChange }: FilterPillsProps<T>) {
  return (
    <View style={styles.pills} accessibilityRole="radiogroup">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={`Show ${option.label}`}
            onPress={() => onChange(option.value)}
            hitSlop={4}
            style={[styles.pill, selected && styles.pillActive]}
          >
            <Text style={[styles.pillText, selected && styles.pillTextActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  pills: { flexDirection: "row", gap: spacing.xs },
  pill: {
    flex: 1,
    minHeight: 40,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.sectionSheet,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  pillActive: { backgroundColor: colors.surface, borderColor: colors.goldBorder },
  pillText: { ...typography.label, color: colors.textSecondary },
  pillTextActive: { color: colors.goldText },
});
