import type { DirectMessageThreadSummary } from "@dravya/shared";
import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { colors, fontScale, radii, shadows, spacing, typography } from "../../../theme/tokens";
import { formatThreadTimestamp } from "../messages-model";
import { PeerAvatar } from "./peer-avatar";

type ThreadCardProps = { thread: DirectMessageThreadSummary; myUserId: string | null; onPress: () => void };

/** One conversation row: avatar, name + role pill, last message preview, time, unread badge. */
export function ThreadCard({ thread, myUserId, onPress }: ThreadCardProps) {
  const { peer, last_message: last, unread_count: unread } = thread;
  const mine = last !== null && last.sender_id === myUserId;
  const preview = last === null ? "Tap to start a conversation" : `${mine ? "You: " : ""}${last.body}`;
  const time = last ? formatThreadTimestamp(last.created_at) : "";

  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={`${peer.full_name}, ${peer.role}.${unread > 0 ? ` ${unread} unread.` : ""} ${preview}`}
      accessibilityHint="Opens the conversation"
      onPress={onPress}
      style={[styles.card, unread > 0 && styles.cardUnread]}
    >
      <PeerAvatar name={peer.full_name} />
      <View style={styles.body}>
        <View style={styles.topRow}>
          <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {peer.full_name}
          </Text>
          <View style={styles.rolePill}>
            <Text style={styles.roleText} maxFontSizeMultiplier={fontScale.header}>
              {peer.role}
            </Text>
          </View>
          <Text style={[styles.time, unread > 0 && styles.timeUnread]} maxFontSizeMultiplier={fontScale.header}>
            {time}
          </Text>
        </View>
        <View style={styles.bottomRow}>
          {mine && last.read_at !== null ? <Ionicons name="checkmark-done" size={15} color={colors.goldText} /> : null}
          <Text style={[styles.preview, last === null && styles.previewEmpty, unread > 0 && styles.previewUnread]} numberOfLines={1}>
            {preview}
          </Text>
          {unread > 0 ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText} maxFontSizeMultiplier={fontScale.header}>
                {unread > 99 ? "99+" : unread}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    backgroundColor: colors.surface,
    ...shadows.card,
  },
  cardUnread: { borderColor: colors.goldBorder },
  body: { flex: 1, minWidth: 0, gap: spacing.xxs },
  topRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  name: { ...typography.cardTitle, color: colors.text, flexShrink: 1 },
  rolePill: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted, borderWidth: 1, borderColor: colors.border },
  roleText: { ...typography.micro, color: colors.textSecondary },
  time: { ...typography.caption, color: colors.textMuted, marginLeft: "auto" },
  timeUnread: { color: colors.goldText, fontWeight: "700" },
  bottomRow: { flexDirection: "row", alignItems: "center", gap: spacing.xxs },
  preview: { ...typography.body, color: colors.textSecondary, flex: 1, minWidth: 0 },
  previewEmpty: { color: colors.textMuted, fontStyle: "italic" },
  previewUnread: { color: colors.text, fontWeight: "600" },
  badge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.status.error.fg,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { ...typography.label, color: colors.textInverse },
});
