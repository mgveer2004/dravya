import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PlannerPersonalEvent } from "../../storage/planner-events";
import { colors, radii, shadows, spacing, typography } from "../../theme/tokens";
import { categoryLabel, categoryStyle } from "./categories";
import { formatClockLabel } from "./reminder-format";

type EventCardProps = {
  event: PlannerPersonalEvent;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
};

/** One personal reminder: category accent, time, optional link, and edit actions on open days. */
export function EventCard({ event, canWrite, onEdit, onDelete }: EventCardProps) {
  const style = categoryStyle(event.category);
  return (
    <View style={styles.card}>
      <View style={[styles.accent, { backgroundColor: style.accent }]} />
      <View style={styles.body}>
        <View style={styles.titleRow}>
          <View style={[styles.badge, { backgroundColor: style.badge }]}>
            <Ionicons name={style.icon} size={16} color={style.iconColor} />
          </View>
          <Text style={styles.title} numberOfLines={2}>
            {event.title}
          </Text>
        </View>
        <View style={styles.meta}>
          <View style={styles.timePill}>
            <Text style={styles.timeText}>{formatClockLabel(event.eventTime)}</Text>
          </View>
          <Text style={styles.category}>{categoryLabel(event.category)}</Text>
        </View>
        {event.linkedEntityName ? (
          <View style={styles.link}>
            <Ionicons name={event.linkedEntityType === "CHEMIST" ? "storefront-outline" : "medkit-outline"} size={13} color={colors.goldText} />
            <Text style={styles.linkText} numberOfLines={1}>
              {event.linkedEntityName}
            </Text>
          </View>
        ) : null}
        {event.note ? (
          <Text style={styles.note} numberOfLines={2}>
            {event.note}
          </Text>
        ) : null}
      </View>
      {canWrite ? (
        <View style={styles.actions}>
          <Pressable accessibilityLabel={`Edit ${event.title}`} onPress={onEdit} style={styles.iconButton}>
            <Ionicons name="create-outline" size={18} color={colors.goldText} />
          </Pressable>
          <Pressable accessibilityLabel={`Delete ${event.title}`} onPress={onDelete} style={styles.iconButton}>
            <Ionicons name="trash-outline" size={18} color={colors.medallionCrimson} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "stretch",
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    overflow: "hidden",
    ...shadows.card,
  },
  accent: { width: 4 },
  body: { flex: 1, minWidth: 0, paddingVertical: spacing.sm, paddingLeft: spacing.sm, paddingRight: spacing.xs, gap: spacing.xs },
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  badge: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  title: { ...typography.bodyStrong, color: colors.text, flex: 1 },
  meta: { flexDirection: "row", alignItems: "center", gap: spacing.xs, flexWrap: "wrap" },
  timePill: { backgroundColor: colors.goldBadge, borderRadius: radii.pill, paddingHorizontal: spacing.xs, paddingVertical: 3 },
  timeText: { ...typography.micro, color: colors.goldText },
  category: { ...typography.caption, color: colors.textMuted },
  link: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
    backgroundColor: colors.surfaceTint,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    paddingHorizontal: spacing.xs,
    paddingVertical: 3,
  },
  linkText: { ...typography.caption, color: colors.text, flexShrink: 1 },
  note: { ...typography.caption, color: colors.textSecondary },
  actions: { justifyContent: "center", paddingRight: spacing.xxs },
  iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
