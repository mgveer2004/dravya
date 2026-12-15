import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { DravyaLogo } from "../../components/dravya-logo";
import { PressableScale } from "../../components/pressable-scale";
import { SheetModal } from "../../components/sheet-modal";
import { colors, fontScale, radii, spacing, touchTarget } from "../../theme/tokens";
import { resolveHeaderSync } from "./header-sync";

type HomeTopBarProps = {
  pending: number;
  failed?: number;
  failedCode?: string | null;
  isOnline: boolean | null;
  unread: number;
  refreshing: boolean;
  onRefreshNow: () => void;
};

/** Logo + wordmark on the left; single-line sync pill (opens the sync sheet) and the notification bell on the right. */
export function HomeTopBar({ pending, failed = 0, failedCode = null, isOnline, unread, refreshing, onRefreshNow }: HomeTopBarProps) {
  const router = useRouter();
  const [syncOpen, setSyncOpen] = useState(false);
  const sync = resolveHeaderSync(pending, isOnline, failed, failedCode);
  const tone = colors.status[sync.tone];

  return (
    <View style={styles.bar}>
      <View style={styles.brand}>
        <DravyaLogo size={34} />
        <Text style={styles.wordmark} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={fontScale.header}>
          DRAVYA HEALTHCARE
        </Text>
      </View>

      <View style={styles.right}>
        <PressableScale
          accessibilityLabel={`Sync status: ${sync.label}. Tap for details`}
          onPress={() => setSyncOpen(true)}
          hitSlop={8}
          style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.border }]}
        >
          <View style={[styles.dot, { backgroundColor: tone.fg }]} />
          <Text style={[styles.pillText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {sync.label}
          </Text>
        </PressableScale>

        <PressableScale
          accessibilityLabel={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
          onPress={() => router.push("/(mr)/(tabs)/notifications")}
          style={styles.bell}
        >
          <Ionicons name="notifications-outline" size={24} color={colors.text} />
          {unread > 0 ? <View style={styles.unreadDot} /> : null}
        </PressableScale>
      </View>

      <SheetModal visible={syncOpen} title="Sync Status" onClose={() => setSyncOpen(false)}>
        <View style={[styles.statusRow, { backgroundColor: tone.bg, borderColor: tone.border }]}>
          <View style={[styles.dot, { backgroundColor: tone.fg }]} />
          <Text style={[styles.statusText, { color: tone.fg }]} maxFontSizeMultiplier={fontScale.header}>
            {sync.detail}
          </Text>
        </View>
        <Button label="Refresh Now" leadingIcon="refresh-outline" loading={refreshing} onPress={onRefreshNow} />
        <Button label="Close" variant="link" onPress={() => setSyncOpen(false)} />
      </SheetModal>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs, minHeight: touchTarget.min },
  brand: { flexDirection: "row", alignItems: "center", gap: spacing.xs, flexShrink: 1, minWidth: 0 },
  wordmark: { fontSize: 14, lineHeight: 18, fontWeight: "700", letterSpacing: 0.6, color: colors.text, flexShrink: 1 },
  right: { flexDirection: "row", alignItems: "center", gap: spacing.xxs, flexShrink: 0 },
  pill: { flexDirection: "row", alignItems: "center", gap: 6, height: 28, paddingHorizontal: spacing.xs, borderRadius: radii.pill, borderWidth: 1 },
  dot: { width: 8, height: 8, borderRadius: radii.pill },
  pillText: { fontSize: 12, lineHeight: 16, fontWeight: "700" },
  bell: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  unreadDot: { position: "absolute", top: 10, right: 11, width: 9, height: 9, borderRadius: radii.pill, backgroundColor: colors.medallionCrimson, borderWidth: 1.5, borderColor: colors.headerBand },
  statusRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, padding: spacing.sm, borderRadius: radii.md, borderWidth: 1 },
  statusText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600" },
});
