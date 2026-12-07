import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import type { MobileRole } from "../session/onboarding-gate";
import { useSession } from "../session/session-context";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { Banner } from "./banner";
import { Button } from "./button";
import { FormScreen } from "./form-screen";

const ROLE_LABEL: Record<MobileRole, string> = { MR: "Medical Representative", ASM: "Area Sales Manager" };

/** Step 4.1 verified shell. The real dashboards (Step 4.2+) replace the body of this screen. */
export function HomeShell({ role }: { role: MobileRole }) {
  const { state, actions } = useSession();
  const [signingOut, setSigningOut] = useState(false);
  const user = state.authUser;
  const territory = state.bootstrap?.territory ?? null;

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
    <FormScreen footer={<Button label="Sign Out" variant="secondary" onPress={confirmSignOut} loading={signingOut} />}>
      <View style={styles.header}>
        <Text style={styles.greeting}>Welcome,</Text>
        <Text style={styles.name} accessibilityRole="header">
          {user?.full_name ?? "—"}
        </Text>
        <Text style={styles.role}>
          {ROLE_LABEL[role]}
          {user?.employee_code ? ` · ${user.employee_code}` : ""}
        </Text>
      </View>

      {state.fromOfflineCache ? (
        <Banner tone="info" title="Offline mode" message="Showing your last synced profile. Work saved here will sync when you're back online." />
      ) : null}

      {territory?.is_benched ? (
        <Banner
          tone="warning"
          title="No areas assigned"
          message="You are currently benched (0 areas). Your ASM will assign your territory; your routes will appear here."
        />
      ) : null}

      <View style={styles.grid}>
        <Stat
          icon="map-outline"
          label={role === "MR" ? "Assigned areas" : "Zones"}
          value={territory ? String(role === "MR" ? territory.assigned_area_count : territory.zone_count) : "—"}
          caption={
            territory
              ? role === "ASM"
                ? `${territory.assigned_area_count} areas`
                : (territory.areas.map((a) => a.name).slice(0, 3).join(", ") || undefined)
              : "Unavailable offline"
          }
        />
        <Stat
          icon="cloud-upload-outline"
          label="Waiting to sync"
          value={String(state.pendingOutboxCount)}
          caption={state.pendingOutboxCount === 0 ? "All records synced" : "Will send when online"}
        />
      </View>
    </FormScreen>
  );
}

function Stat({ icon, label, value, caption }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string; caption?: string }) {
  return (
    <View style={styles.stat} accessible accessibilityLabel={`${label}: ${value}${caption ? `. ${caption}` : ""}`}>
      <Ionicons name={icon} size={24} color={colors.brand} />
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
      {caption ? (
        <Text style={styles.statCaption} numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { gap: spacing.xxs, paddingTop: spacing.md },
  greeting: { ...typography.body, color: colors.textMuted },
  name: { ...typography.title, color: colors.text },
  role: { ...typography.bodyStrong, color: colors.brand },
  grid: { flexDirection: "row", gap: spacing.md },
  stat: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.xxs,
  },
  statValue: { ...typography.display, color: colors.text },
  statLabel: { ...typography.label, color: colors.text },
  statCaption: { ...typography.caption, color: colors.textMuted },
});
