import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import type { RouteSummaryCounts } from "../view-models";
import { RouteSummaryGrid } from "./route-summary-grid";

function PanelHeading({ icon, title, body }: { icon: keyof typeof Ionicons.glyphMap; title: string; body: string }) {
  return (
    <View style={styles.header}>
      <View style={styles.icon}>
        <Ionicons name={icon} size={20} color={colors.field.primary} />
      </View>
      <View style={styles.text}>
        <Text style={styles.title} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
          {title}
        </Text>
        <Text style={styles.body}>{body}</Text>
      </View>
    </View>
  );
}

/** Shown once End Route committed: tracking has stopped, today's counts, and the way back Home. */
export function RouteEndedPanel({ counts, onHome }: { counts: RouteSummaryCounts; onHome: () => void }) {
  const goHome = useSinglePress(onHome);
  return (
    <View style={styles.panel}>
      <PanelHeading icon="flag-outline" title="Route Ended" body="Tracking has stopped. Your visits are saved on this phone and sync when you are online." />
      <RouteSummaryGrid counts={counts} stage="ENDED" />
      <Button label="Back to Home" variant="field" onPress={goHome} trailingIcon="home-outline" />
    </View>
  );
}

/** Every visit is final (nothing pending, nothing skipped): close the day, or add a last-minute stop. */
export function AllStopsDonePanel({ onEndRoute, onAddStop }: { onEndRoute: () => void; onAddStop: () => void }) {
  const end = useSinglePress(onEndRoute);
  const add = useSinglePress(onAddStop);
  return (
    <View style={styles.panel}>
      <PanelHeading
        icon="checkmark-done-outline"
        title="All Stops Completed"
        body="Every visit on today's route is final. End your route with a short note for your ASM."
      />
      <Button label="End Route & Add Daily Note" variant="danger" leadingIcon="flag-outline" onPress={end} />
      <Button label="Add Stop" variant="tint" leadingIcon="add" onPress={add} accessibilityHint="Add a doctor or chemist from your areas" />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: spacing.sm },
  header: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
  icon: {
    width: 40,
    height: 40,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.field.primaryTint,
    borderWidth: 1,
    borderColor: colors.field.primaryTintBorder,
  },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...typography.heading, color: colors.text },
  body: { ...typography.body, color: colors.textSecondary },
});
