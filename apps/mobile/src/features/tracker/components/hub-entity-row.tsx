import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { HubRow } from "../view-models";
import { TrackerPill } from "./tracker-pill";

type Props = { row: HubRow; onLogVisit: (row: HubRow) => void; onDidNotMeet: (row: HubRow) => void };

/** One doctor / chemist in the Modal Hub: its doorstep lock state, live countdown, and its two actions. */
export function HubEntityRow({ row, onLogVisit, onDidNotMeet }: Props) {
  const logVisit = useSinglePress(() => onLogVisit(row));
  const didNotMeet = useSinglePress(() => onDidNotMeet(row));
  const resolved = row.state === "RESOLVED";

  return (
    <View style={[styles.row, resolved && styles.rowResolved]}>
      <View style={styles.header}>
        <Ionicons name={row.isChemist ? "storefront-outline" : "medkit-outline"} size={18} color={colors.field.primary} />
        <View style={styles.headerText}>
          <Text style={styles.name} numberOfLines={1}>
            {row.name}
          </Text>
          <Text style={styles.type} numberOfLines={1}>
            {row.typeLabel}
          </Text>
        </View>
        {row.badge ? <TrackerPill label={row.badge.label} tone={row.badge.tone} /> : null}
      </View>

      {resolved || row.state === "UNLOCKED" ? null : (
        <View style={styles.status} accessibilityLiveRegion={row.state === "DWELLING" ? "polite" : "none"}>
          <Ionicons name={row.state === "DWELLING" ? "hourglass-outline" : "lock-closed-outline"} size={16} color={colors.textSecondary} />
          <Text style={styles.message}>{row.message}</Text>
          {row.distanceLabel ? <Text style={styles.distance}>{row.distanceLabel}</Text> : null}
        </View>
      )}

      {row.progress !== null && !resolved ? (
        <View style={styles.track} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View style={[styles.fill, { width: `${Math.round(row.progress * 100)}%` }]} />
        </View>
      ) : null}

      {resolved ? null : (
        <View style={styles.actions}>
          <Button label="Log Visit" variant="field" dense onPress={logVisit} disabled={!row.actionsEnabled} containerStyle={styles.flex} />
          <Button label="Did Not Meet" variant="tint" dense onPress={didNotMeet} disabled={!row.actionsEnabled} containerStyle={styles.flex} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  rowResolved: { backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  headerText: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...typography.cardTitle, color: colors.text },
  type: { ...typography.caption, color: colors.textMuted },
  status: { flexDirection: "row", alignItems: "center", gap: spacing.xs, flexWrap: "wrap" },
  message: { ...typography.body, ...tabularNums, color: colors.textSecondary, flexShrink: 1 },
  distance: { ...typography.caption, ...tabularNums, color: colors.textMuted },
  track: { height: 6, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted, overflow: "hidden" },
  fill: { height: 6, borderRadius: radii.pill, backgroundColor: colors.field.primary },
  actions: { flexDirection: "row", gap: spacing.sm },
  flex: { flex: 1 },
});
