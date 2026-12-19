import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { SheetModal } from "../../../components/sheet-modal";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../../theme/tokens";
import { SYNC_QUEUE_READ_ERROR, type SyncIssuesState } from "../sync-issues-controller";
import { ALL_SYNCED_MESSAGE, ALL_SYNCED_TITLE, buildSyncIssues, type SyncIssueItem, type SyncSummaryRow } from "../sync-issues-model";
import { SyncIssueRow } from "./sync-issue-row";
import { SyncSummaryStrip } from "./sync-summary-strip";

type SyncIssuesModalProps = {
  visible: boolean;
  /** The header pill's status line (`Pending · 3`, `Offline`…). */
  status: { tone: "success" | "warning"; detail: string };
  isOnline: boolean | null;
  state: SyncIssuesState;
  /** Home's Refresh Now (or a pull-to-refresh) is already running. */
  refreshing: boolean;
  onSyncNow: () => void;
  onRetry: (clientUuid: string) => void;
  onReload: () => void;
  onClose: () => void;
};

/** What is still on this phone: rejected records first, then records waiting to upload, then one line per background group. */
export function SyncIssuesModal({ visible, status, isOnline, state, refreshing, onSyncNow, onRetry, onReload, onClose }: SyncIssuesModalProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const view = useMemo(
    () => (state.inspection && state.checkedAt ? buildSyncIssues(state.inspection, { isOnline, now: state.checkedAt }) : null),
    [state.inspection, state.checkedAt, isOnline],
  );
  const busy = state.syncing || state.retryingId !== null || refreshing;
  const tone = colors.status[status.tone];

  const renderItems = (items: SyncIssueItem[]) =>
    items.map((item) => (
      <SyncIssueRow
        key={item.id}
        item={item}
        expanded={expandedId === item.id}
        onToggle={() => setExpandedId((current) => (current === item.id ? null : item.id))}
        retrying={state.retryingId === item.id}
        disabled={busy}
        onRetry={() => onRetry(item.id)}
      />
    ));

  return (
    <SheetModal
      visible={visible}
      title="Sync Status"
      onClose={onClose}
      expand
      headerRight={
        <Pressable accessibilityRole="button" accessibilityLabel="Close sync status" onPress={onClose} style={styles.close}>
          <Ionicons name="close" size={22} color={colors.textSecondary} />
        </Pressable>
      }
    >
      <View style={[styles.statusRow, { backgroundColor: tone.bg, borderColor: tone.border }]}>
        <View style={[styles.dot, { backgroundColor: tone.fg }]} />
        <Text style={[styles.statusText, { color: tone.fg }]} maxFontSizeMultiplier={fontScale.header}>
          {status.detail}
        </Text>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {!view && state.status === "loading" ? (
          <View style={styles.stateCard} accessibilityLabel="Checking this phone's sync queue">
            <ActivityIndicator color={colors.goldText} />
            <Text style={styles.stateText}>Checking this phone&apos;s sync queue…</Text>
          </View>
        ) : null}
        {!view && state.status === "error" ? (
          <View style={styles.stateCard}>
            <Text style={styles.stateText} accessibilityRole="alert">
              {SYNC_QUEUE_READ_ERROR}
            </Text>
            <Button label="Try Again" variant="secondary" leadingIcon="refresh-outline" onPress={onReload} containerStyle={styles.stretch} />
          </View>
        ) : null}

        {view?.allSynced ? (
          <View style={styles.stateCard}>
            <View style={styles.syncedIcon}>
              <Ionicons name="checkmark-circle" size={28} color={colors.status.success.fg} />
            </View>
            <Text style={styles.stateTitle} accessibilityRole="header">
              {ALL_SYNCED_TITLE}
            </Text>
            <Text style={styles.stateText}>{ALL_SYNCED_MESSAGE}</Text>
          </View>
        ) : null}

        {view && !view.allSynced ? (
          <>
            <SyncSummaryStrip counts={view.counts} />
            {view.attention.length > 0 ? (
              <Section title="Needs Attention" note="Rejected records stay saved on this phone. Nothing is deleted.">
                {renderItems(view.attention)}
              </Section>
            ) : null}
            {view.waiting.length > 0 ? <Section title="Waiting to Sync">{renderItems(view.waiting)}</Section> : null}
            {view.background.length > 0 ? (
              <Section title="Background">
                {view.background.map((row) => (
                  <BackgroundRow key={row.key} row={row} />
                ))}
              </Section>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      <Button label="Sync & Retry Now" leadingIcon="sync-outline" loading={state.syncing || refreshing} disabled={busy} onPress={onSyncNow} />
    </SheetModal>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
        {title}
      </Text>
      {note ? <Text style={styles.sectionNote}>{note}</Text> : null}
      {children}
    </View>
  );
}

function BackgroundRow({ row }: { row: SyncSummaryRow }) {
  const palette = colors.status[row.tone];
  return (
    <View style={styles.backgroundRow} accessible accessibilityLabel={row.text}>
      <Ionicons name={row.icon} size={18} color={palette.fg} />
      <Text style={styles.backgroundText}>{row.text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  close: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginRight: -spacing.xs },
  statusRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, padding: spacing.sm, borderRadius: radii.md, borderWidth: 1 },
  dot: { width: 8, height: 8, borderRadius: radii.pill },
  statusText: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, fontWeight: "600" },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: spacing.md, paddingBottom: spacing.xs },
  stateCard: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.lg, paddingHorizontal: spacing.md, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border },
  stateTitle: { ...typography.heading, color: colors.text, textAlign: "center" },
  stateText: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  syncedIcon: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", backgroundColor: colors.status.success.bg, borderWidth: 1, borderColor: colors.status.success.border },
  stretch: { alignSelf: "stretch" },
  section: { gap: spacing.xs },
  sectionTitle: { ...typography.eyebrow, color: colors.textSecondary },
  sectionNote: { ...typography.caption, color: colors.textMuted },
  backgroundRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: touchTarget.min, paddingHorizontal: spacing.sm, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border },
  backgroundText: { ...typography.body, color: colors.text, flex: 1, minWidth: 0 },
});
