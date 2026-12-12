import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, radii, spacing, typography } from "../../theme/tokens";

/** Champagne card shown only on a Joint Visit Day. */
export function JointVisitBanner({ text }: { text: string }) {
  return (
    <View style={styles.card} accessible accessibilityRole="summary" accessibilityLabel={text}>
      <Ionicons name="people-outline" size={20} color={colors.goldText} />
      <Text style={styles.text}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  text: { ...typography.bodyStrong, color: colors.text, flex: 1 },
});
