import Ionicons from "@expo/vector-icons/Ionicons";
import { useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { PageScreen } from "../../../components/page-screen";
import { PressableScale } from "../../../components/pressable-scale";
import { resolveGpsStatus } from "../../../features/home/gps-status";
import { SyncStatusSheet } from "../../../features/home/sync-status-sheet";
import { useHeaderSync } from "../../../features/home/use-header-sync";
import { useRefreshNow } from "../../../features/home/use-refresh-now";
import { useGuardedNavigate } from "../../../hooks/use-guarded-navigate";
import { appVersion } from "../../../platform/app-version";
import { useSession } from "../../../session/session-context";
import { useSignOut } from "../../../session/use-sign-out";
import { colors, fontScale, radii, shadows, sizes, spacing, typography, type StatusTone } from "../../../theme/tokens";

export default function MrProfile() {
  const open = useGuardedNavigate();
  const { state } = useSession();
  const sync = useHeaderSync();
  const { refreshNow, refreshing } = useRefreshNow();
  const [syncOpen, setSyncOpen] = useState(false);
  const { confirmSignOut, signingOut, signOutDialog } = useSignOut();

  const user = state.authUser;
  const areas = state.bootstrap?.territory.areas ?? [];
  const gps = resolveGpsStatus(state.location);
  const version = appVersion ?? "—";
  const initial = (user?.full_name ?? "?").trim().slice(0, 1).toUpperCase();

  return (
    <PageScreen title="Profile">
      <View style={styles.card}>
        <View style={styles.identity}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{initial}</Text>
          </View>
          <View style={styles.identityText}>
            <Text style={styles.name} numberOfLines={1}>
              {user?.full_name ?? "—"}
            </Text>
            <Text style={styles.sub} numberOfLines={1}>
              Medical Representative{user?.employee_code ? ` • ${user.employee_code}` : ""}
            </Text>
          </View>
        </View>

        <View style={styles.block}>
          <Text style={styles.label}>Assigned Areas</Text>
          {areas.length === 0 ? (
            <Text style={styles.value}>{state.bootstrap?.territory.is_benched ? "None yet. Your ASM will assign one." : "—"}</Text>
          ) : (
            <View style={styles.areaWrap}>
              {areas.map((area) => (
                <View key={area.id} style={styles.areaPill}>
                  <Text style={styles.areaPillText} numberOfLines={1}>
                    {area.code}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </View>

        <Row label="GPS Permission">
          <StatusPill label={gps.label} tone={colors.status[gps.tone]} />
        </Row>
        <PressableScale accessibilityLabel={`Sync Status: ${sync.label}. Tap for details`} onPress={() => setSyncOpen(true)} style={styles.row}>
          <Text style={styles.label}>Sync Status</Text>
          <View style={styles.rowValue}>
            <StatusPill label={sync.label} tone={colors.status[sync.tone]} />
            <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
          </View>
        </PressableScale>
        <Row label="App Version" last>
          <Text style={styles.value}>{version}</Text>
        </Row>
      </View>

      <PressableScale accessibilityLabel="My Planner" onPress={() => open("/(mr)/planner")} style={styles.link}>
        <View style={styles.linkLeft}>
          <View style={styles.iconCircle}>
            <Ionicons name="calendar-outline" size={20} color={colors.goldText} />
          </View>
          <Text style={styles.linkText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            My Planner
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      </PressableScale>

      <PressableScale accessibilityLabel="My Performance" onPress={() => open("/(mr)/performance")} style={styles.link}>
        <View style={styles.linkLeft}>
          <View style={styles.iconCircle}>
            <Ionicons name="trophy-outline" size={20} color={colors.goldText} />
          </View>
          <Text style={styles.linkText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            My Performance
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      </PressableScale>

      <Button label="Sign Out" variant="secondary" leadingIcon="log-out-outline" onPress={confirmSignOut} loading={signingOut} />
      {signOutDialog}
      <SyncStatusSheet
        visible={syncOpen}
        sync={sync}
        refreshing={refreshing}
        onRefreshNow={() => void refreshNow({ isOnline: sync.isOnline, pending: state.pendingOutboxCount })}
        onClose={() => setSyncOpen(false)}
      />
    </PageScreen>
  );
}

function Row({ label, children, last = false }: { label: string; children: ReactNode; last?: boolean }) {
  return (
    <View style={[styles.row, last && styles.rowLast]}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

function StatusPill({ label, tone }: { label: string; tone: StatusTone }) {
  return (
    <View style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.border }]}>
      <Text style={[styles.pillText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: spacing.md, gap: spacing.sm, borderRadius: radii.xl, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderElevated, ...shadows.elevated },
  identity: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  avatar: { width: 52, height: 52, borderRadius: radii.pill, backgroundColor: colors.tabActivePill, borderWidth: 1, borderColor: colors.goldRing, alignItems: "center", justifyContent: "center" },
  avatarText: { ...typography.title, color: colors.goldText },
  identityText: { flex: 1, minWidth: 0 },
  name: { ...typography.title, color: colors.text },
  sub: { ...typography.caption, color: colors.textSecondary },
  block: { gap: spacing.xs, paddingTop: spacing.xs, paddingBottom: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
  label: { ...typography.label, color: colors.textSecondary },
  value: { ...typography.bodyStrong, color: colors.text },
  areaWrap: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  areaPill: { height: 28, paddingHorizontal: spacing.xs, justifyContent: "center", borderRadius: radii.pill, backgroundColor: colors.status.info.bg, borderWidth: 1, borderColor: colors.status.info.border },
  areaPillText: { fontSize: 11, lineHeight: 14, fontWeight: "700", color: colors.status.info.fg },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm, minHeight: 44, borderBottomWidth: 1, borderBottomColor: colors.border },
  rowValue: { flexDirection: "row", alignItems: "center", gap: spacing.xxs, flexShrink: 1 },
  rowLast: { borderBottomWidth: 0 },
  pill: { height: 26, paddingHorizontal: spacing.xs, justifyContent: "center", borderRadius: radii.pill, borderWidth: 1, flexShrink: 1 },
  pillText: { fontSize: 12, lineHeight: 16, fontWeight: "700" },
  link: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs, minHeight: 56, paddingHorizontal: spacing.md, borderRadius: radii.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, ...shadows.card },
  linkLeft: { flexDirection: "row", alignItems: "center", gap: spacing.sm, flex: 1, minWidth: 0 },
  linkText: { ...typography.bodyStrong, color: colors.text, flexShrink: 1 },
  iconCircle: { width: sizes.iconCircle, height: sizes.iconCircle, borderRadius: radii.pill, backgroundColor: colors.surfaceTint, alignItems: "center", justifyContent: "center" },
});
