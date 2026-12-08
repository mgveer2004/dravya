import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MyTerritoriesResponse } from "../api/read-models";
import { resolveSyncPill } from "../home/sync-pill";
import { firstName, resolveTerritoryLabel } from "../home/territory-label";
import { useIsOnline, useTerritory, useUnreadCount } from "../home/use-home-data";
import type { MobileRole } from "../session/onboarding-gate";
import { useSession } from "../session/session-context";
import { flusher } from "../services/runtime";
import { colors, radii, spacing, touchTarget, typography } from "../theme/tokens";
import { getIstGreeting } from "../utils/ist-date";
import { Button } from "./button";
import { Badge } from "./home-ui";
import { useToast } from "./toast";

const ROLE_LABEL: Record<MobileRole, string> = { MR: "Medical Representative", ASM: "Area Sales Manager" };

/** Sticky top bar for both Home screens: greeting, territory, sync status, notification bell and profile sheet. */
export function HomeHeader({ role }: { role: MobileRole }) {
  const router = useRouter();
  const toast = useToast();
  const { state } = useSession();
  const isOnline = useIsOnline();
  const unread = useUnreadCount();
  const { loaded: territory } = useTerritory();
  const [profileOpen, setProfileOpen] = useState(false);
  const [flushing, setFlushing] = useState(false);

  const user = state.authUser;
  const name = firstName(user?.full_name);
  const territoryLabel = resolveTerritoryLabel(role, state.bootstrap, territory?.data ?? null);
  const pill = resolveSyncPill(state.pendingOutboxCount, isOnline);

  const onSyncPress = async () => {
    if (isOnline === false) {
      toast.show("No connection. Pending records will send automatically when you're back online.", "info");
      return;
    }
    if (state.pendingOutboxCount === 0) {
      toast.show("All records are synced.", "info");
      return;
    }
    setFlushing(true);
    try {
      const result = await flusher.flushNow();
      toast.show(
        result.stopReason === "DRAINED"
          ? `Synced ${result.accepted + result.rejected} record${result.accepted + result.rejected === 1 ? "" : "s"}.`
          : "Couldn't finish syncing. Will retry automatically.",
        result.stopReason === "DRAINED" ? "info" : "warning",
      );
    } catch {
      toast.show("Couldn't sync right now. Will retry automatically.", "warning");
    } finally {
      setFlushing(false);
    }
  };

  return (
    <View style={styles.header}>
      <View style={styles.topRow}>
        <View style={styles.greetingWrap}>
          <Text style={styles.greeting} numberOfLines={1} accessibilityRole="header">
            {getIstGreeting()}
            {name ? `, ${name}` : ""}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
          onPress={() => router.push(role === "MR" ? "/(mr)/notifications" : "/(asm)/notifications")}
          style={styles.iconButton}
        >
          <Ionicons name={unread > 0 ? "notifications" : "notifications-outline"} size={26} color={colors.brand} />
          {unread > 0 ? (
            <View style={styles.bellBadge}>
              <Text style={styles.bellBadgeText}>{unread > 99 ? "99+" : unread}</Text>
            </View>
          ) : null}
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Profile and sign out" onPress={() => setProfileOpen(true)} style={styles.iconButton}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{(name || "?").slice(0, 1).toUpperCase()}</Text>
          </View>
        </Pressable>
      </View>

      <View style={styles.bottomRow}>
        <View style={styles.territoryWrap}>
          {territoryLabel ? <Badge label={territoryLabel} tone={territoryLabel.startsWith("Benched") ? "warning" : "brand"} icon="location-outline" /> : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Sync status: ${pill.label}`}
          disabled={flushing}
          onPress={() => void onSyncPress()}
          hitSlop={8}
          style={styles.syncPress}
        >
          <Badge label={flushing ? "Syncing…" : pill.label} tone={pill.tone} icon={pill.icon} />
        </Pressable>
      </View>

      <ProfileSheet role={role} visible={profileOpen} onClose={() => setProfileOpen(false)} territory={territory?.data ?? null} />
    </View>
  );
}

function ProfileSheet({
  role,
  visible,
  onClose,
  territory,
}: {
  role: MobileRole;
  visible: boolean;
  onClose: () => void;
  territory: MyTerritoriesResponse | null;
}) {
  const { state, actions } = useSession();
  const insets = useSafeAreaInsets();
  const [signingOut, setSigningOut] = useState(false);
  const user = state.authUser;

  const territoryLines: string[] =
    territory?.role === "MR"
      ? territory.areas.map((a) => `${a.name} • ${a.micro_areas.length} micro-area${a.micro_areas.length === 1 ? "" : "s"}`)
      : territory?.role === "ASM"
        ? territory.zones.map((z) => `${z.name} • ${z.areas.length} area${z.areas.length === 1 ? "" : "s"}`)
        : (state.bootstrap?.territory.areas ?? []).map((a) => a.name);

  const signOut = async () => {
    setSigningOut(true);
    try {
      await actions.logout();
    } finally {
      setSigningOut(false);
    }
  };

  const confirmSignOut = () => {
    const pending = state.pendingOutboxCount;
    Alert.alert(
      "Sign out of Dravya?",
      pending > 0
        ? `${pending} record${pending === 1 ? " has" : "s have"} not synced yet. Dravya will try to send them first; anything still unsent will be permanently deleted from this phone.`
        : "All Dravya data on this phone will be removed.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Sign Out", style: "destructive", onPress: () => void signOut() },
      ],
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={styles.backdropFill} onPress={onClose} accessibilityLabel="Close profile" accessibilityRole="button" />
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
          <View style={styles.grabber} />
          <ScrollView contentContainerStyle={styles.sheetContent} showsVerticalScrollIndicator={false}>
            <Text style={styles.sheetName} accessibilityRole="header">
              {user?.full_name ?? "—"}
            </Text>
            <Text style={styles.sheetRole}>{ROLE_LABEL[role]}</Text>

            <Row label="Employee code" value={user?.employee_code ?? "—"} />
            <Row label="Role" value={role} />
            <Row label="Waiting to sync" value={String(state.pendingOutboxCount)} />
            <View style={styles.rowBlock}>
              <Text style={styles.rowLabel}>{role === "MR" ? "Assigned territories" : "Zones you manage"}</Text>
              {territoryLines.length === 0 ? (
                <Text style={styles.rowValueLeft}>{state.bootstrap?.territory.is_benched ? "None (benched)" : "—"}</Text>
              ) : (
                territoryLines.map((line) => (
                  <Text key={line} style={styles.rowValueLeft}>
                    {line}
                  </Text>
                ))
              )}
            </View>

            <View style={styles.sheetActions}>
              <Button label="Sign Out" variant="secondary" onPress={confirmSignOut} loading={signingOut} />
              <Button label="Close" variant="link" onPress={onClose} />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  topRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: touchTarget.min },
  greetingWrap: { flex: 1, minWidth: 0 },
  greeting: { ...typography.title, color: colors.text },
  iconButton: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  bellBadge: {
    position: "absolute",
    top: 4,
    right: 2,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    backgroundColor: colors.danger,
    alignItems: "center",
    justifyContent: "center",
  },
  bellBadgeText: { color: colors.onBrand, fontSize: 12, fontWeight: "800" },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.brand, alignItems: "center", justifyContent: "center" },
  avatarText: { color: colors.onBrand, fontSize: 18, fontWeight: "800" },
  bottomRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs, minHeight: 32 },
  territoryWrap: { flex: 1, minWidth: 0, flexDirection: "row" },
  syncPress: { minHeight: 32, justifyContent: "center" },
  backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: "flex-end" },
  backdropFill: { flex: 1 },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: radii.lg, borderTopRightRadius: radii.lg, maxHeight: "85%" },
  grabber: { alignSelf: "center", width: 44, height: 5, borderRadius: 3, backgroundColor: colors.border, marginTop: spacing.sm },
  sheetContent: { padding: spacing.lg, gap: spacing.sm },
  sheetName: { ...typography.title, color: colors.text },
  sheetRole: { ...typography.bodyStrong, color: colors.brand, marginBottom: spacing.xs },
  row: { flexDirection: "row", justifyContent: "space-between", gap: spacing.md, paddingVertical: spacing.xs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowBlock: { gap: spacing.xxs, paddingVertical: spacing.xs },
  rowLabel: { ...typography.label, color: colors.textMuted },
  rowValue: { ...typography.bodyStrong, color: colors.text, flexShrink: 1, textAlign: "right" },
  rowValueLeft: { ...typography.bodyStrong, color: colors.text },
  sheetActions: { gap: spacing.xs, marginTop: spacing.md },
});
