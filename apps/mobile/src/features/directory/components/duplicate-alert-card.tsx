import Ionicons from "@expo/vector-icons/Ionicons";
import { NEARBY_DUPLICATE_WARNING_METERS } from "@dravya/shared";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import { duplicateHitLine, type DuplicateHit } from "../duplicate-detection";

type Props = { kind: "doctor" | "chemist"; hits: readonly DuplicateHit[]; reviewer?: string };

/** Non-blocking amber warning: existing entries within 100 m of the pin, or with a similar name in this Micro-Area. */
export function DuplicateAlertCard({ kind, hits, reviewer = "your ASM" }: Props) {
  if (hits.length === 0) return null;
  const noun = kind === "doctor" ? "doctor" : "chemist";
  return (
    <View style={styles.card} accessibilityRole="alert" accessibilityLiveRegion="polite">
      <View style={styles.header}>
        <Ionicons name="warning-outline" size={18} color={colors.status.warning.fg} />
        <Text style={styles.title} maxFontSizeMultiplier={fontScale.header}>
          Possible duplicate {noun}
        </Text>
      </View>
      {hits.map((hit) => (
        <View key={hit.id} style={styles.hit}>
          <Text style={styles.hitName} numberOfLines={1}>
            {hit.name}
          </Text>
          <Text style={styles.hitLine} numberOfLines={1}>
            {duplicateHitLine(hit)}
          </Text>
        </View>
      ))}
      <Text style={styles.footer}>
        {`Already listed within ${NEARBY_DUPLICATE_WARNING_METERS}m or under a similar name. Check it is not the same ${noun}; you can still submit and ${reviewer} will review it.`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.status.warning.border,
    backgroundColor: colors.status.warning.bg,
  },
  header: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  title: { flexShrink: 1, ...typography.bodyStrong, color: colors.status.warning.fg },
  hit: { gap: 2 },
  hitName: { ...typography.bodyStrong, color: colors.text },
  hitLine: { ...typography.caption, color: colors.status.warning.fg },
  footer: { ...typography.caption, color: colors.textSecondary },
});
