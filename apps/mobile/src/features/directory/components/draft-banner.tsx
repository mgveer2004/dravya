import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { colors, radii, spacing, typography } from "../../../theme/tokens";

/** Subtle "Draft restored" strip with a Discard action, shown when a saved draft was loaded into the form. */
export function DraftBanner({ onDiscard }: { onDiscard: () => void }) {
  return (
    <View style={styles.box} accessibilityLiveRegion="polite">
      <Ionicons name="document-text-outline" size={18} color={colors.goldText} />
      <Text style={styles.text}>Draft restored</Text>
      <PressableScale accessibilityRole="button" accessibilityLabel="Discard draft" onPress={onDiscard} style={styles.discard}>
        <Text style={styles.discardText}>Discard</Text>
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingLeft: spacing.sm,
    paddingRight: spacing.xxs,
    minHeight: 44,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.hairlineWarm,
    backgroundColor: colors.tabActivePill,
  },
  text: { flex: 1, ...typography.caption, color: colors.goldText },
  discard: { paddingHorizontal: spacing.sm, minHeight: 44, alignItems: "center", justifyContent: "center" },
  discardText: { ...typography.button, color: colors.medallionCrimson },
});
