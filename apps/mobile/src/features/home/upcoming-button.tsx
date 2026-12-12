import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../components/pressable-scale";
import { colors, fontScale, radii, shadows, spacing, typography } from "../../theme/tokens";

/** Full-width white outlined row beneath the hero: opens the read-only week-ahead schedule. */
export function UpcomingButton({ onPress }: { onPress: () => void }) {
  return (
    <PressableScale accessibilityLabel="View Upcoming Planned Doctors" onPress={onPress} style={styles.row}>
      <View style={styles.left}>
        <Ionicons name="trail-sign-outline" size={18} color={colors.goldText} />
        <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          View Upcoming Planned Doctors
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  row: {
    height: 50,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    ...shadows.card,
  },
  left: { flexDirection: "row", alignItems: "center", gap: spacing.xs, flex: 1, minWidth: 0 },
  label: { ...typography.bodyStrong, color: colors.text, flexShrink: 1 },
});
