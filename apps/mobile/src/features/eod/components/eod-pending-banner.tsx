import Ionicons from "@expo/vector-icons/Ionicons";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../../theme/tokens";

type EodPendingBannerProps = { message: string; syncing: boolean; onSyncNow: () => void };

/** Amber note on Today while queued work has not reached the server, with a one-tap outbox flush. */
export function EodPendingBanner({ message, syncing, onSyncNow }: EodPendingBannerProps) {
  const tone = colors.status.warning;
  return (
    <View style={[styles.box, { backgroundColor: tone.bg, borderColor: tone.border }]} accessibilityRole="alert" accessibilityLiveRegion="polite">
      <View style={styles.texts}>
        <Ionicons name="cloud-upload-outline" size={20} color={tone.fg} />
        <Text style={styles.message}>{message}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Sync now"
        accessibilityState={{ disabled: syncing, busy: syncing }}
        disabled={syncing}
        onPress={onSyncNow}
        style={({ pressed }) => [styles.action, { borderColor: tone.border }, pressed && styles.actionPressed]}
      >
        {syncing ? <ActivityIndicator size="small" color={tone.fg} /> : <Ionicons name="sync-outline" size={16} color={tone.fg} />}
        <Text style={[styles.actionText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {syncing ? "Syncing…" : "Sync Now"}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: radii.md, borderWidth: 1, padding: spacing.sm, gap: spacing.sm },
  texts: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  message: { ...typography.body, color: colors.text, flex: 1, minWidth: 0 },
  action: {
    alignSelf: "flex-end",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    borderWidth: 1,
    backgroundColor: colors.surface,
  },
  actionPressed: { backgroundColor: colors.surfaceTint },
  actionText: { ...typography.bodyStrong },
});
