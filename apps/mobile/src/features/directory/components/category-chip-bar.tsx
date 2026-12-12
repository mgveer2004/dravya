import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { colors, radii, spacing, typography } from "../../../theme/tokens";
import type { Chip } from "../entries";

type Props = { chips: readonly Chip[]; active: string; onChange: (value: string) => void; edgePadding?: number };

/** Horizontal, scrollable chip row: active chip is champagne with burnished-gold text, others are white. */
export function CategoryChipBar({ chips, active, onChange, edgePadding = 0 }: Props) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.row, { paddingHorizontal: edgePadding }]}
      style={styles.scroll}
    >
      {chips.map((chip) => {
        const selected = chip.value === active;
        return (
          <Pressable
            key={chip.value}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={`${chip.label} filter`}
            onPress={() => onChange(chip.value)}
            style={[styles.chip, selected && styles.chipActive]}
          >
            <Text style={[styles.label, selected && styles.labelActive]} numberOfLines={1}>
              {chip.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  row: { gap: spacing.xs, alignItems: "center", paddingVertical: 2 },
  chip: {
    height: 34,
    paddingHorizontal: 14,
    justifyContent: "center",
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  chipActive: { backgroundColor: colors.tabActivePill, borderColor: colors.goldBorder },
  label: { ...typography.label, fontWeight: "500", color: colors.textSecondary },
  labelActive: { color: colors.goldText, fontWeight: "600" },
});
