import Ionicons from "@expo/vector-icons/Ionicons";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SheetModal } from "../../../components/sheet-modal";
import { colors, radii, spacing, typography } from "../../../theme/tokens";
import { groupStopRows, TRACKER_COPY, type StopOverviewRow } from "../view-models";
import { AddStopButton } from "./add-stop-button";
import { StopGoRow } from "./stop-go-row";

type Props = {
  stops: readonly StopOverviewRow[];
  /** Set while ARRIVED with unfinished visits: GO is disabled and this explains why. */
  switchLockReason: string | null;
  /** Omitted once the route has ended (read-only list). */
  onGo?: (stopId: string, label: string) => unknown;
  onAddStop?: () => void;
  onClose: () => void;
};

/** Today's route by section (Active now · Planned · Skipped · Completed) with 1-tap GO on every planned or skipped stop. */
export function StopsOverviewSheet({ stops, switchLockReason, onGo, onAddStop, onClose }: Props) {
  const sections = groupStopRows(stops);
  return (
    <SheetModal visible title="Today's Stops" onClose={onClose} headerRight={onAddStop ? <AddStopButton onPress={onAddStop} /> : undefined}>
      {switchLockReason && onGo ? (
        <View style={styles.lock} accessible accessibilityRole="alert" accessibilityLabel={TRACKER_COPY.switchLocked}>
          <Ionicons name="lock-closed-outline" size={16} color={colors.status.warning.fg} />
          <Text style={styles.lockText}>{TRACKER_COPY.switchLocked}</Text>
        </View>
      ) : null}
      <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
        {sections.map((section) => (
          <View key={section.key} style={styles.section}>
            <Text style={styles.sectionTitle} accessibilityRole="header">
              {`${section.title} · ${section.rows.length}`}
            </Text>
            {section.rows.map((row) => (
              <StopGoRow key={row.stopId} row={row} onGo={onGo} />
            ))}
          </View>
        ))}
      </ScrollView>
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  lock: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.status.warning.bg,
    borderWidth: 1,
    borderColor: colors.status.warning.border,
  },
  lockText: { ...typography.bodyStrong, color: colors.status.warning.fg, flex: 1 },
  list: { gap: spacing.md, paddingBottom: spacing.xs },
  section: { gap: spacing.xs },
  sectionTitle: { ...typography.eyebrow, color: colors.textMuted },
});
