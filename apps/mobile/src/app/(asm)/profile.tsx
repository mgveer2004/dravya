import Ionicons from "@expo/vector-icons/Ionicons";
import type { Href } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { PageScreen } from "../../components/page-screen";
import { PressableScale } from "../../components/pressable-scale";
import { asmZoneSummary } from "../../features/asm/asm-areas";
import { useTerritory, useUnreadCount } from "../../home/use-home-data";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useSession } from "../../session/session-context";
import { useSignOut } from "../../session/use-sign-out";
import { colors, fontScale, radii, shadows, sizes, spacing, typography } from "../../theme/tokens";

type IconName = keyof typeof Ionicons.glyphMap;

/** ASM Profile & Menu: identity, territory (zone), shortcuts to Alerts and the live map, and Sign Out. */
export default function AsmProfile() {
  const open = useGuardedNavigate();
  const { state } = useSession();
  const { loaded: territory } = useTerritory();
  const unread = useUnreadCount();
  const { confirmSignOut, signingOut, signOutDialog } = useSignOut();

  const user = state.authUser;
  const initial = (user?.full_name ?? "?").trim().slice(0, 1).toUpperCase();
  const zone = asmZoneSummary(territory?.data ?? null);

  return (
    <PageScreen title="Profile" showBack backFallback="/(asm)/(tabs)">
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
              Area Sales Manager{user?.employee_code ? ` • ${user.employee_code}` : ""}
            </Text>
          </View>
        </View>

        <View style={styles.row}>
          <Text style={styles.label}>Email</Text>
          <Text style={styles.value} numberOfLines={1}>
            {user?.email ?? "—"}
          </Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label}>Role</Text>
          <Text style={styles.value}>ASM</Text>
        </View>

        <View style={[styles.row, styles.lastRow]}>
          <Text style={styles.label}>Territory</Text>
          <Text style={[styles.value, styles.territory]} numberOfLines={2}>
            {zone?.territoryDisplay ?? "—"}
          </Text>
        </View>
      </View>

      <MenuLink label={unread > 0 ? `Notifications (${unread > 99 ? "99+" : unread})` : "Notifications"} icon="notifications-outline" href="/(asm)/notifications" open={open} />
      <MenuLink label="Live MR Map" icon="navigate-outline" href="/(asm)/live-map" open={open} />

      <Button label="Sign Out" variant="secondary" leadingIcon="log-out-outline" onPress={confirmSignOut} loading={signingOut} />
      {signOutDialog}
    </PageScreen>
  );
}

function MenuLink({ label, icon, href, open }: { label: string; icon: IconName; href: Href; open: (href: Href) => void }) {
  return (
    <PressableScale accessibilityLabel={label} onPress={() => open(href)} style={styles.link}>
      <View style={styles.linkLeft}>
        <View style={styles.iconCircle}>
          <Ionicons name={icon} size={20} color={colors.goldText} />
        </View>
        <Text style={styles.linkText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {label}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </PressableScale>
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
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm, minHeight: 44, borderBottomWidth: 1, borderBottomColor: colors.border },
  lastRow: { borderBottomWidth: 0 },
  label: { ...typography.label, color: colors.textSecondary },
  value: { ...typography.bodyStrong, color: colors.text, flexShrink: 1 },
  territory: { textAlign: "right", letterSpacing: 0.3 },
  link: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs, minHeight: 56, paddingHorizontal: spacing.md, borderRadius: radii.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, ...shadows.card },
  linkLeft: { flexDirection: "row", alignItems: "center", gap: spacing.sm, flex: 1, minWidth: 0 },
  linkText: { ...typography.bodyStrong, color: colors.text, flexShrink: 1 },
  iconCircle: { width: sizes.iconCircle, height: sizes.iconCircle, borderRadius: radii.pill, backgroundColor: colors.surfaceTint, alignItems: "center", justifyContent: "center" },
});
