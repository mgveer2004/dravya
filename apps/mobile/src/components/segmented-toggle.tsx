import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, typography } from "../theme/tokens";

type Option<T extends string> = { value: T; label: string };

/** Gold pill toggle used by the planner (Week / Month) and the scorecard (This Month / Today). */
export function SegmentedToggle<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.track} accessibilityRole="tablist">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={option.label}
            onPress={() => onChange(option.value)}
            style={[styles.item, selected && styles.itemOn]}
          >
            <Text style={[styles.label, selected && styles.labelOn]} maxFontSizeMultiplier={fontScale.header}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: "row",
    backgroundColor: colors.sectionSheet,
    borderRadius: radii.pill,
    padding: spacing.xxs,
    gap: spacing.xxs,
  },
  item: {
    flex: 1,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
  },
  itemOn: { backgroundColor: colors.goldHero },
  label: { ...typography.label, color: colors.textMuted },
  labelOn: { color: colors.goldInk },
});
