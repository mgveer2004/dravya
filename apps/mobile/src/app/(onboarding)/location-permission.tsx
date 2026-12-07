import Ionicons from "@expo/vector-icons/Ionicons";
import { useCallback, useEffect, useState } from "react";
import { AppState, Linking, Platform, StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { FormScreen } from "../../components/form-screen";
import {
  checkAlwaysOnLocationStatus,
  ensureAlwaysOnLocation,
  getAlwaysOnLocationBlocker,
  type AlwaysOnLocationStatus,
} from "../../permissions/location-guard";
import { useSession } from "../../session/session-context";
import { colors, radii, spacing, typography } from "../../theme/tokens";

const SETTINGS_PATH =
  Platform.OS === "ios"
    ? ["Settings", "Dravya", "Location", "Always"]
    : ["Settings", "Permissions", "Location", "Allow all the time"];

export default function LocationPermissionScreen() {
  const { actions } = useSession();
  const [status, setStatus] = useState<AlwaysOnLocationStatus | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [askedOnce, setAskedOnce] = useState(false);

  const recheck = useCallback(() => {
    checkAlwaysOnLocationStatus().then(setStatus, () => setStatus(null));
    void actions.refreshLocation();
  }, [actions]);

  // Initial check, then again every time the user returns from OS Settings.
  useEffect(() => {
    recheck();
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") recheck();
    });
    return () => sub.remove();
  }, [recheck]);

  const request = async () => {
    setRequesting(true);
    try {
      setStatus(await ensureAlwaysOnLocation());
      setAskedOnce(true);
      await actions.refreshLocation();
    } finally {
      setRequesting(false);
    }
  };

  const blocker = status ? getAlwaysOnLocationBlocker(status) : null;
  const needsSettings =
    blocker === "FOREGROUND_BLOCKED" ||
    blocker === "BACKGROUND_BLOCKED" ||
    (askedOnce && (blocker === "BACKGROUND_DENIED" || blocker === "FOREGROUND_DENIED"));
  const foregroundOnly = status?.foregroundGranted === true && !status.backgroundGranted;

  return (
    <FormScreen
      footer={
        needsSettings ? (
          <>
            <Button label="Open App Settings" onPress={() => void Linking.openSettings()} />
            <Button label="I've changed it — check again" variant="link" onPress={recheck} />
          </>
        ) : (
          <Button
            label={status?.foregroundGranted ? "Allow All the Time" : "Allow Location"}
            onPress={request}
            loading={requesting}
          />
        )
      }
    >
      <View style={styles.header}>
        <View style={styles.iconCircle}>
          <Ionicons name="navigate-circle-outline" size={52} color={colors.brand} />
        </View>
        <Text style={styles.title} accessibilityRole="header">
          Allow location all the time
        </Text>
        <Text style={styles.body}>
          Dravya verifies each doctor and chemist visit with your location during your shift. It must keep working
          when your phone is locked or in your pocket, so choose{" "}
          <Text style={styles.strong}>{Platform.OS === "ios" ? "\"Always\"" : "\"Allow all the time\""}</Text>.
        </Text>
      </View>

      {status && !status.servicesEnabled ? (
        <Banner
          tone="warning"
          title="Location is turned off"
          message="Turn on Location in your phone's quick settings. Visits cannot be verified while it is off."
        />
      ) : null}

      {foregroundOnly ? (
        <Banner
          tone="warning"
          title={'"While using the app" is not enough'}
          message="Dravya needs background location during your shift. Change the permission to always allow."
        />
      ) : null}

      {needsSettings ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Change it in Settings</Text>
          <View style={styles.path}>
            {SETTINGS_PATH.map((segment, i) => (
              <View key={segment} style={styles.segmentRow}>
                {i > 0 ? <Ionicons name="chevron-forward" size={16} color={colors.textMuted} /> : null}
                <Text style={[styles.segment, i === SETTINGS_PATH.length - 1 && styles.segmentFinal]}>{segment}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.cardBody}>Dravya continues automatically as soon as you come back.</Text>
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Two quick steps</Text>
          <Step n={1} done={status?.foregroundGranted === true} text="Allow location access for Dravya." />
          <Step
            n={2}
            done={status?.backgroundGranted === true}
            text={Platform.OS === "ios" ? 'Then choose "Change to Always Allow".' : 'Then choose "Allow all the time".'}
          />
        </View>
      )}
    </FormScreen>
  );
}

function Step({ n, done, text }: { n: number; done: boolean; text: string }) {
  return (
    <View style={styles.step}>
      <View style={[styles.stepBadge, done && styles.stepBadgeDone]}>
        {done ? <Ionicons name="checkmark" size={18} color={colors.onBrand} /> : <Text style={styles.stepNumber}>{n}</Text>}
      </View>
      <Text style={styles.cardBody}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: "center", gap: spacing.sm, paddingTop: spacing.lg },
  iconCircle: {
    width: 88,
    height: 88,
    borderRadius: radii.pill,
    backgroundColor: colors.brandTint,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { ...typography.title, color: colors.text, textAlign: "center" },
  body: { ...typography.body, color: colors.textMuted, textAlign: "center" },
  strong: { fontWeight: "700", color: colors.text },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  cardTitle: { ...typography.heading, color: colors.text },
  cardBody: { ...typography.body, color: colors.text, flex: 1 },
  path: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.xxs },
  segmentRow: { flexDirection: "row", alignItems: "center", gap: spacing.xxs },
  segment: { ...typography.bodyStrong, color: colors.text },
  segmentFinal: { color: colors.brand },
  step: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  stepBadge: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    borderWidth: 2,
    borderColor: colors.brand,
    alignItems: "center",
    justifyContent: "center",
  },
  stepBadgeDone: { backgroundColor: colors.brand },
  stepNumber: { ...typography.label, color: colors.brand },
});
