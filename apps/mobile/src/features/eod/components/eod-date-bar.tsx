import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../../theme/tokens";

type EodDateBarProps = {
  label: string;
  canGoOlder: boolean;
  canGoNewer: boolean;
  showToday: boolean;
  onOlder: () => void;
  onNewer: () => void;
  onOpenPicker: () => void;
  onToday: () => void;
};

/** `<  Today · Fri, 18 Dec ▾  >`. The older chevron stops 59 days back; the newer one stops on today. */
export function EodDateBar({ label, canGoOlder, canGoNewer, showToday, onOlder, onNewer, onOpenPicker, onToday }: EodDateBarProps) {
  return (
    <View style={styles.wrap}>
      <View style={styles.bar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Previous day"
          accessibilityState={{ disabled: !canGoOlder }}
          disabled={!canGoOlder}
          onPress={onOlder}
          hitSlop={4}
          style={styles.step}
        >
          <Ionicons name="chevron-back" size={20} color={canGoOlder ? colors.text : colors.chevronMuted} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Selected day ${label}. Choose another day`}
          onPress={onOpenPicker}
          style={({ pressed }) => [styles.pill, pressed && styles.pillPressed]}
        >
          <Ionicons name="calendar-outline" size={16} color={colors.goldText} />
          <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {label}
          </Text>
          <Ionicons name="chevron-down" size={16} color={colors.textSecondary} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Next day"
          accessibilityState={{ disabled: !canGoNewer }}
          disabled={!canGoNewer}
          onPress={onNewer}
          hitSlop={4}
          style={styles.step}
        >
          <Ionicons name="chevron-forward" size={20} color={canGoNewer ? colors.text : colors.chevronMuted} />
        </Pressable>
      </View>
      {showToday ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Jump to today" onPress={onToday} hitSlop={8} style={styles.today}>
          <Ionicons name="return-down-back-outline" size={14} color={colors.goldText} />
          <Text style={styles.todayText} maxFontSizeMultiplier={fontScale.header}>
            Today
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs },
  bar: {
    minHeight: touchTarget.min + spacing.xs,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    paddingHorizontal: spacing.xxs,
  },
  step: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  pill: {
    flex: 1,
    minWidth: 0,
    minHeight: touchTarget.min,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.md,
  },
  pillPressed: { backgroundColor: colors.surfaceTint },
  label: { ...typography.heading, color: colors.text, flexShrink: 1, minWidth: 0 },
  today: {
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    minHeight: 32,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  todayText: { ...typography.label, color: colors.goldText },
});
