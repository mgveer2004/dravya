import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { Button } from "./button";

export type ComingSoonProps = {
  title: string;
  /** The build step that delivers this screen, e.g. "4.10". */
  step: string;
  description: string;
  icon?: keyof typeof Ionicons.glyphMap;
  /** Show a Back button (for screens opened from a shortcut rather than from the tab bar). */
  showBack?: boolean;
};

/** Reusable placeholder so a tab or shortcut that belongs to a later step never dead-ends or crashes. */
export function ComingSoon({ title, step, description, icon = "construct-outline", showBack = false }: ComingSoonProps) {
  const router = useRouter();
  return (
    <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
      <View style={styles.body}>
        <View style={styles.iconWrap}>
          <Ionicons name={icon} size={40} color={colors.brand} />
        </View>
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        <View style={styles.stepPill}>
          <Text style={styles.stepText}>Coming in Step {step}</Text>
        </View>
        <Text style={styles.description}>{description}</Text>
        {showBack ? (
          <View style={styles.back}>
            <Button label="Go Back" variant="secondary" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />
          </View>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  body: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.lg, gap: spacing.md },
  iconWrap: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: colors.brandTint,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { ...typography.title, color: colors.text, textAlign: "center" },
  stepPill: { backgroundColor: colors.warningTint, borderColor: colors.warning, borderWidth: 1, borderRadius: radii.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  stepText: { ...typography.label, color: colors.warning },
  description: { ...typography.body, color: colors.textMuted, textAlign: "center", maxWidth: 340 },
  back: { alignSelf: "stretch", marginTop: spacing.md },
});
