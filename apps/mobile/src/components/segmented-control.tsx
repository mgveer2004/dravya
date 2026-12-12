import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, radii, spacing, typography } from "../theme/tokens";

type Props<T extends string> = {
  label?: string;
  options: readonly { value: T; label: string; sublabel?: string }[];
  value: T | null;
  onChange: (value: T) => void;
  error?: string | null;
};

/** Equal-width choice row (Doctor | Chemist, Class A | B | C, Front Door | Main Gate). Active = champagne + gold text. */
export function SegmentedControl<T extends string>({ label, options, value, onChange, error }: Props<T>) {
  return (
    <View style={styles.wrapper}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <View style={styles.row}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={option.label}
              onPress={() => onChange(option.value)}
              style={[styles.segment, selected && styles.segmentActive, error ? styles.segmentError : null]}
            >
              <Text style={[styles.segmentLabel, selected && styles.segmentLabelActive]} numberOfLines={1}>
                {option.label}
              </Text>
              {option.sublabel ? (
                <Text style={[styles.segmentSub, selected && styles.segmentSubActive]} numberOfLines={1}>
                  {option.sublabel}
                </Text>
              ) : null}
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
  row: { flexDirection: "row", gap: spacing.xs },
  segment: {
    flex: 1,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  segmentActive: { backgroundColor: colors.tabActivePill, borderColor: colors.goldBorder },
  segmentError: { borderColor: colors.danger },
  segmentLabel: { ...typography.bodyStrong, color: colors.textSecondary },
  segmentLabelActive: { color: colors.goldText },
  segmentSub: { ...typography.micro, color: colors.textMuted },
  segmentSubActive: { color: colors.goldText },
  error: { ...typography.caption, color: colors.danger },
});
