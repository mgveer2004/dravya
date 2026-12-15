import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../theme/tokens";

type PerformanceMonthBarProps = {
  label: string;
  canGoOlder: boolean;
  canGoNewer: boolean;
  onOlder: () => void;
  onNewer: () => void;
};

/** Compact `< December 2026 >` control. Chevrons disable at the edges of the last six IST months. */
export function PerformanceMonthBar({ label, canGoOlder, canGoNewer, onOlder, onNewer }: PerformanceMonthBarProps) {
  return (
    <View style={styles.bar} accessibilityRole="adjustable" accessibilityLabel={`Month ${label}`}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Previous month"
        accessibilityState={{ disabled: !canGoOlder }}
        disabled={!canGoOlder}
        onPress={onOlder}
        hitSlop={8}
        style={styles.step}
      >
        <Ionicons name="chevron-back" size={18} color={canGoOlder ? colors.text : colors.chevronMuted} />
      </Pressable>
      <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Next month"
        accessibilityState={{ disabled: !canGoNewer }}
        disabled={!canGoNewer}
        onPress={onNewer}
        hitSlop={8}
        style={styles.step}
      >
        <Ionicons name="chevron-forward" size={18} color={canGoNewer ? colors.text : colors.chevronMuted} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: touchTarget.min,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    paddingHorizontal: spacing.xxs,
  },
  step: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  label: { ...typography.heading, color: colors.text, flex: 1, textAlign: "center" },
});
