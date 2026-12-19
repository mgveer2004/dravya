import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import type { ActivityEntityKind } from "../activity-logs-helpers";
import { typeLabel } from "../screen-model";

/** `Doctor` (info blue) / `Chemist` (champagne) type badge. */
export function EntityTypePill({ kind }: { kind: ActivityEntityKind }) {
  const doctor = kind === "doctor";
  return (
    <View style={[styles.pill, doctor ? styles.doctor : styles.chemist]}>
      <Text style={[styles.text, { color: doctor ? colors.status.info.fg : colors.goldText }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {typeLabel(kind)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { flexShrink: 0, minHeight: 22, paddingHorizontal: spacing.xs, borderRadius: radii.pill, borderWidth: 1, justifyContent: "center" },
  doctor: { backgroundColor: colors.status.info.bg, borderColor: colors.status.info.border },
  chemist: { backgroundColor: colors.goldBadge, borderColor: colors.goldBorder },
  text: { ...typography.micro },
});
