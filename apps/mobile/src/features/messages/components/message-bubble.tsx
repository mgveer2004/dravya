import type { DirectMessage } from "@dravya/shared";
import Ionicons from "@expo/vector-icons/Ionicons";
import { memo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors, radii, spacing, typography } from "../../../theme/tokens";
import { formatBubbleTimestamp } from "../messages-model";
import { messagesPalette } from "../messages-palette";

/** WhatsApp-style bubble: own messages right in graphite with a sent / read tick, the ASM's left on a white card. */
export const MessageBubble = memo(function MessageBubble({ message, mine, peerName }: { message: DirectMessage; mine: boolean; peerName: string }) {
  const read = message.read_at !== null;
  const time = formatBubbleTimestamp(message.created_at);
  return (
    <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
      <View
        style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}
        accessible
        accessibilityLabel={`${mine ? "You" : peerName}: ${message.body}. ${time}${mine ? (read ? ". Read" : ". Sent") : ""}`}
      >
        <Text style={[styles.body, mine && styles.bodyMine]} selectable>
          {message.body}
        </Text>
        <View style={styles.meta}>
          <Text style={[styles.time, mine && styles.timeMine]}>{time}</Text>
          {mine ? <Ionicons name={read ? "checkmark-done" : "checkmark"} size={14} color={read ? colors.goldHighlight : colors.onCharcoalMuted} /> : null}
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: "row", paddingVertical: 3 },
  rowMine: { justifyContent: "flex-end", paddingLeft: spacing.xxl },
  rowTheirs: { justifyContent: "flex-start", paddingRight: spacing.xxl },
  bubble: { maxWidth: "100%", paddingHorizontal: spacing.sm, paddingTop: spacing.xs, paddingBottom: 6, borderRadius: radii.lg, gap: 2 },
  bubbleMine: { backgroundColor: colors.action, borderBottomRightRadius: 6 },
  bubbleTheirs: { backgroundColor: colors.surface, borderWidth: 1, borderColor: messagesPalette.bubbleTheirsBorder, borderBottomLeftRadius: 6 },
  body: { ...typography.body, fontSize: 15, lineHeight: 21, color: colors.text },
  bodyMine: { color: colors.onAction },
  meta: { flexDirection: "row", alignItems: "center", alignSelf: "flex-end", gap: 4 },
  time: { ...typography.micro, fontWeight: "500", color: colors.textMuted },
  timeMine: { color: colors.onCharcoalMuted },
});
