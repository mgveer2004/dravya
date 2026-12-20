import Ionicons from "@expo/vector-icons/Ionicons";
import type { Href } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useGuardedBack } from "../hooks/use-guarded-navigate";
import { colors, radii, shadows, spacing, typography } from "../theme/tokens";
import { AmbientGoldCanvas } from "./ambient-gold-canvas";
import { Button } from "./button";

export type ComingSoonProps = {
  title: string;
  /** The build step that delivers this screen, e.g. "4.10". */
  step: string;
  description: string;
  icon?: keyof typeof Ionicons.glyphMap;
  /** Show a Back button (for screens opened from a shortcut rather than from the tab bar). */
  showBack?: boolean;
  /** Where Go Back lands when there is no screen beneath this one. */
  backFallback?: Href;
};

/** Reusable placeholder so a tab or shortcut that belongs to a later step never dead-ends or crashes. */
export function ComingSoon({ title, step, description, icon = "construct-outline", showBack = false, backFallback = "/" }: ComingSoonProps) {
  const goBack = useGuardedBack(backFallback);
  return (
    <AmbientGoldCanvas>
      <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
        <View style={styles.body}>
          <View style={styles.card}>
            <View style={styles.iconWrap}>
              <Ionicons name={icon} size={30} color={colors.goldText} />
            </View>
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
            <View style={styles.stepPill}>
              <Text style={styles.stepText} numberOfLines={1}>
                Coming in Step {step}
              </Text>
            </View>
            <Text style={styles.description}>{description}</Text>
            {showBack ? (
              <View style={styles.back}>
                <Button label="Go Back" variant="secondary" onPress={goBack} />
              </View>
            ) : null}
          </View>
        </View>
      </SafeAreaView>
    </AmbientGoldCanvas>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  body: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.screen },
  card: {
    alignSelf: "stretch",
    maxWidth: 420,
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.lg,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderElevated,
    ...shadows.elevated,
  },
  iconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.surfaceTint,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { ...typography.title, color: colors.text, textAlign: "center" },
  stepPill: {
    backgroundColor: colors.status.warning.bg,
    borderColor: colors.status.warning.border,
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  stepText: { ...typography.label, color: colors.status.warning.fg },
  description: { ...typography.body, color: colors.textSecondary, textAlign: "center", maxWidth: 340 },
  back: { alignSelf: "stretch", marginTop: spacing.sm },
});
