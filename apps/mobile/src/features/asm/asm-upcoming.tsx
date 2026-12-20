import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import type { SlimPlannerEvent } from "../../api/read-models";
import { colors, spacing, typography } from "../../theme/tokens";
import { AsmHomeSection } from "./asm-home-section";
import { plannerWhen } from "./planner-format";

const PREVIEW = 2;

/** The next two My Planner entries; a compact empty state when nothing is scheduled. */
export function AsmUpcoming({ events, onOpenPlanner }: { events: readonly SlimPlannerEvent[] | null; onOpenPlanner: () => void }) {
  const next = (events ?? []).slice(0, PREVIEW);
  return (
    <AsmHomeSection title="Upcoming Schedule" linkLabel="Open Planner →" onLink={onOpenPlanner}>
      {next.map((event, index) => (
        <PlannerRow key={event.id} event={event} divider={index > 0} />
      ))}
      {next.length === 0 ? (
        <Text style={styles.empty}>{events === null ? "Your planner couldn't load. Pull down to try again." : "Nothing scheduled in the next 30 days."}</Text>
      ) : null}
    </AsmHomeSection>
  );
}

export function PlannerRow({ event, divider }: { event: SlimPlannerEvent; divider: boolean }) {
  const when = plannerWhen(event);
  return (
    <View style={[styles.row, divider && styles.divider]} accessible accessibilityLabel={`${event.title}. ${when}`}>
      <View style={styles.icon}>
        <Ionicons name="calendar-outline" size={18} color={colors.goldText} />
      </View>
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1}>
          {event.title}
        </Text>
        <Text style={styles.when} numberOfLines={1}>
          {when}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  divider: { borderTopWidth: 1, borderTopColor: colors.hairlineWarm, paddingTop: spacing.sm },
  icon: { width: 34, height: 34, borderRadius: 10, backgroundColor: colors.goldBadge, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, minWidth: 0 },
  title: { ...typography.bodyStrong, color: colors.text },
  when: { ...typography.caption, color: colors.textSecondary },
  empty: { ...typography.body, color: colors.textMuted },
});
