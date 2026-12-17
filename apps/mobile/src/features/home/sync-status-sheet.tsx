import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { SheetModal } from "../../components/sheet-modal";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../theme/tokens";
import type { HeaderSyncState } from "./header-sync";

type SyncStatusSheetProps = {
  visible: boolean;
  sync: HeaderSyncState;
  refreshing: boolean;
  onRefreshNow: () => void;
  onClose: () => void;
};

/** The one Sync Status sheet (Home pill and Profile row): status line, business vs GPS breakdown, Refresh Now. */
export function SyncStatusSheet({ visible, sync, refreshing, onRefreshNow, onClose }: SyncStatusSheetProps) {
  const tone = colors.status[sync.tone];
  return (
    <SheetModal visible={visible} title="Sync Status" onClose={onClose}>
      <View style={[styles.statusRow, { backgroundColor: tone.bg, borderColor: tone.border }]}>
        <View style={[styles.dot, { backgroundColor: tone.fg }]} />
        <Text style={[styles.statusText, { color: tone.fg }]} maxFontSizeMultiplier={fontScale.header}>
          {sync.detail}
        </Text>
      </View>
      <View style={styles.breakdown}>
        <CountRow label="Visits, route events & new entries" value={sync.workPending} />
        <CountRow label="Background GPS points" value={sync.gpsPending} last />
      </View>
      <Button label="Refresh Now" leadingIcon="refresh-outline" loading={refreshing} onPress={onRefreshNow} />
      <Button label="Close" variant="link" onPress={onClose} />
    </SheetModal>
  );
}

function CountRow({ label, value, last = false }: { label: string; value: number; last?: boolean }) {
  return (
    <View style={[styles.countRow, last && styles.countRowLast]} accessible accessibilityLabel={`${label}: ${value} waiting`}>
      <Text style={styles.countLabel} numberOfLines={2} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
      <Text style={styles.countValue} maxFontSizeMultiplier={fontScale.header}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  statusRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, padding: spacing.sm, borderRadius: radii.md, borderWidth: 1 },
  dot: { width: 8, height: 8, borderRadius: radii.pill },
  statusText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600" },
  breakdown: { borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, paddingHorizontal: spacing.sm },
  countRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm, minHeight: 44, borderBottomWidth: 1, borderBottomColor: colors.border },
  countRowLast: { borderBottomWidth: 0 },
  countLabel: { ...typography.label, color: colors.textSecondary, flex: 1, minWidth: 0 },
  countValue: { ...typography.bodyStrong, ...tabularNums, color: colors.text },
});
