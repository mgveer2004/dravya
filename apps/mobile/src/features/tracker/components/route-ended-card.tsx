import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, radii, shadows, spacing, typography } from "../../../theme/tokens";
import type { RouteSummaryCounts } from "../view-models";
import { RouteSummaryGrid } from "./route-summary-grid";

/** Shown once End Route committed: tracking has stopped, today's counts, and the way back Home. */
export function RouteEndedCard({ counts, onHome }: { counts: RouteSummaryCounts; onHome: () => void }) {
  const goHome = useSinglePress(onHome);
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.icon}>
          <Ionicons name="flag-outline" size={20} color={colors.status.success.fg} />
        </View>
        <View style={styles.text}>
          <Text style={styles.title} accessibilityRole="header">
            Route Ended
          </Text>
          <Text style={styles.body}>Tracking has stopped. Your visits are saved on this phone and sync when you are online.</Text>
        </View>
      </View>
      <RouteSummaryGrid counts={counts} stage="ENDED" />
      <Button label="Back to Home" onPress={goHome} trailingIcon="home-outline" />
    </View>
  );
}

/** Every stop is finished but the route is still open: the MR closes the day with End Route. */
export function AllStopsDoneCard({ onEndRoute }: { onEndRoute: () => void }) {
  const end = useSinglePress(onEndRoute);
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.icon}>
          <Ionicons name="checkmark-done-outline" size={20} color={colors.status.success.fg} />
        </View>
        <View style={styles.text}>
          <Text style={styles.title} accessibilityRole="header">
            All Stops Completed
          </Text>
          <Text style={styles.body}>Every stop on today&apos;s route is finished. Tap End Route to stop tracking.</Text>
        </View>
      </View>
      <Button label="End Route" onPress={end} leadingIcon="flag-outline" />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderElevated,
    ...shadows.elevated,
  },
  header: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
  icon: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.status.success.bg,
    borderWidth: 1,
    borderColor: colors.status.success.border,
  },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...typography.heading, color: colors.text },
  body: { ...typography.body, color: colors.textSecondary },
});
