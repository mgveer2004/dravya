import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing, typography } from "../../../theme/tokens";
import type { TerritoryHeaderView } from "../screen-model";

/** Assigned Area name(s) and the Micro-Area / doctor / chemist counts. */
export function TerritoryHeaderCard({ header }: { header: TerritoryHeaderView }) {
  return (
    <View style={styles.card} accessible accessibilityLabel={`${header.title}. ${header.summary}`}>
      <View style={styles.icon}>
        <Ionicons name="location-outline" size={18} color={colors.goldText} />
      </View>
      <View style={styles.texts}>
        <Text style={styles.eyebrow} maxFontSizeMultiplier={fontScale.header}>
          Assigned Area
        </Text>
        <Text style={styles.title} maxFontSizeMultiplier={fontScale.header}>
          {header.title}
        </Text>
        <Text style={styles.summary} maxFontSizeMultiplier={fontScale.header}>
          {header.summary}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    backgroundColor: colors.surface,
    ...shadows.card,
  },
  icon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.goldBadge,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  eyebrow: { ...typography.eyebrow, color: colors.goldText },
  title: { ...typography.heading, color: colors.text, flexShrink: 1 },
  summary: { ...typography.caption, color: colors.textSecondary },
});
