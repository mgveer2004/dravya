import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { MicroAreaChip } from "../activity-logs-helpers";

type MicroAreaChipsProps = { chips: readonly MicroAreaChip[]; active: string; onChange: (value: string) => void };

/** Horizontal `All · 4th Block (12) · 9th Block (7)` row; the active chip is champagne with burnished-gold text. */
export function MicroAreaChips({ chips, active, onChange }: MicroAreaChipsProps) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.row}>
      {chips.map((chip) => {
        const selected = chip.value === active;
        return (
          <Pressable
            key={chip.value}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={`${chip.label}, ${chip.count} ${chip.count === 1 ? "entity" : "entities"}`}
            onPress={() => onChange(chip.value)}
            hitSlop={{ top: 5, bottom: 5 }}
            style={({ pressed }) => [styles.chip, selected && styles.chipActive, pressed && !selected && styles.chipPressed]}
          >
            <Text style={[styles.label, selected && styles.labelActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {chip.label}
            </Text>
            <Text style={[styles.count, selected && styles.labelActive]} maxFontSizeMultiplier={fontScale.header}>
              {chip.count}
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
    minHeight: 34,
    maxWidth: 200,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  chipActive: { backgroundColor: colors.tabActivePill, borderColor: colors.goldBorder },
  chipPressed: { backgroundColor: colors.surfaceTint },
  label: { ...typography.label, fontWeight: "500", color: colors.textSecondary, flexShrink: 1, minWidth: 0 },
  labelActive: { color: colors.goldText, fontWeight: "700" },
  count: { ...typography.micro, ...tabularNums, color: colors.textMuted },
});
