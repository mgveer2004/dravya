import Ionicons from "@expo/vector-icons/Ionicons";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, shadows, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import { directionsUrl, type ActiveStopView } from "../view-models";

const VISIBLE_ENTITIES = 3;

type Props = {
  stop: ActiveStopView;
  visitCompleteEnabled: boolean;
  visitCompleteLabel: string;
  divertEnabled: boolean;
  onVisitComplete: () => void;
  onDivert: () => void;
};

/** Bottom card for the armed stop: who is here, how far, Directions, then Visit Complete and Divert Stop in the thumb zone. */
export function ActiveStopCard({ stop, visitCompleteEnabled, visitCompleteLabel, divertEnabled, onVisitComplete, onDivert }: Props) {
  const openVisit = useSinglePress(onVisitComplete);
  const openDivert = useSinglePress(onDivert);
  const openDirections = useSinglePress(() => {
    if (stop.directions) void Linking.openURL(directionsUrl(stop.directions)).catch(() => undefined);
  });
  const hidden = stop.entities.length - VISIBLE_ENTITIES;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={[styles.seq, stop.arrived && styles.seqArrived]}>
          <Text style={[styles.seqText, stop.arrived && styles.seqTextArrived]} maxFontSizeMultiplier={fontScale.kpi}>
            {stop.number}
          </Text>
        </View>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {stop.title}
          </Text>
          {stop.distanceLabel ? (
            <Text style={styles.distance} numberOfLines={1}>
              {stop.distanceLabel}
            </Text>
          ) : null}
        </View>
        {stop.directions ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Directions to ${stop.title}`}
            onPress={openDirections}
            style={({ pressed }) => [styles.directions, pressed && styles.pressed]}
          >
            <Ionicons name="navigate-outline" size={20} color={colors.goldText} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.entities}>
        {stop.entities.slice(0, VISIBLE_ENTITIES).map((entity) => (
          <View key={entity.entityId} style={styles.entityRow}>
            <Ionicons
              name={entity.resolved ? "checkmark-circle" : entity.isChemist ? "storefront-outline" : "medkit-outline"}
              size={16}
              color={entity.resolved ? colors.status.success.fg : colors.textSecondary}
            />
            <Text style={styles.entityName} numberOfLines={1}>
              {entity.name}
            </Text>
            <Text style={styles.entityType} numberOfLines={1}>
              {entity.typeLabel}
            </Text>
          </View>
        ))}
        {hidden > 0 ? <Text style={styles.more}>+{hidden} more</Text> : null}
      </View>

      <Button
        label={visitCompleteLabel}
        leadingIcon={visitCompleteEnabled ? "checkmark-done-outline" : "lock-closed-outline"}
        disabled={!visitCompleteEnabled}
        onPress={openVisit}
        accessibilityHint={visitCompleteEnabled ? "Opens the check-in hub for everyone at this stop" : undefined}
      />
      <Button label="Divert Stop" variant="secondary" leadingIcon="return-up-forward-outline" disabled={!divertEnabled} onPress={openDivert} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderElevated,
    ...shadows.elevated,
  },
  header: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  seq: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  seqArrived: { backgroundColor: colors.status.success.bg, borderColor: colors.status.success.border },
  seqText: { ...typography.heading, ...tabularNums, color: colors.goldText },
  seqTextArrived: { color: colors.status.success.fg },
  headerText: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...typography.heading, color: colors.text },
  distance: { ...typography.caption, ...tabularNums, color: colors.textSecondary },
  directions: {
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  pressed: { opacity: 0.85 },
  entities: { gap: spacing.xxs },
  entityRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  entityName: { ...typography.bodyStrong, color: colors.text, flexShrink: 1 },
  entityType: { ...typography.caption, color: colors.textMuted, flexShrink: 0 },
  more: { ...typography.caption, color: colors.textMuted },
});
