import Ionicons from "@expo/vector-icons/Ionicons";
import * as Application from "expo-application";
import * as Device from "expo-device";
import * as IntentLauncher from "expo-intent-launcher";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Linking, StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { FormScreen } from "../../components/form-screen";
import { getBatteryGuideForDevice } from "../../permissions/battery-oem";
import { useSession } from "../../session/session-context";
import { colors, radii, spacing, typography } from "../../theme/tokens";

async function openAppDetailsSettings(): Promise<void> {
  const packageName = Application.applicationId;
  if (packageName) {
    try {
      await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.APPLICATION_DETAILS_SETTINGS, {
        data: `package:${packageName}`,
      });
      return;
    } catch {
      // Some OEM builds reject the explicit intent; fall through to the generic settings deep link.
    }
  }
  await Linking.openSettings();
}

export default function BatteryGuideScreen() {
  const { actions } = useSession();
  const guide = useMemo(() => getBatteryGuideForDevice(Device.manufacturer, Device.brand), []);
  const [openedSettings, setOpenedSettings] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const awaitingReturn = useRef(false);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active" && awaitingReturn.current) {
        awaitingReturn.current = false;
        setOpenedSettings(true);
      }
    });
    return () => sub.remove();
  }, []);

  const openSettings = async () => {
    awaitingReturn.current = true;
    try {
      await openAppDetailsSettings();
    } catch {
      setError("Couldn't open Settings automatically. Open Settings → Apps → Dravya manually.");
    } finally {
      // startActivityAsync settles when the user returns; Linking.openSettings settles immediately.
      setOpenedSettings(true);
    }
  };

  const finish = async () => {
    if (!openedSettings || saving) return;
    setSaving(true);
    setError(null);
    try {
      await actions.completeBatteryGuide();
    } catch {
      setError("We couldn't save this step. Please try again.");
      setSaving(false);
    }
  };

  return (
    <FormScreen
      footer={
        <>
          <Button label="Open App Settings" variant={openedSettings ? "secondary" : "primary"} onPress={openSettings} />
          <Button
            label="I've Enabled It — Continue"
            onPress={finish}
            disabled={!openedSettings}
            loading={saving}
            accessibilityHint={openedSettings ? undefined : "Open App Settings first"}
          />
        </>
      }
    >
      <View style={styles.header}>
        <View style={styles.iconCircle}>
          <Ionicons name="battery-charging-outline" size={48} color={colors.brand} />
        </View>
        <Text style={styles.title} accessibilityRole="header">
          Keep Dravya running
        </Text>
        <Text style={styles.body}>
          {guide.label} phones can stop apps in the background to save battery. That would pause your visit check-ins
          mid-shift. Make these two changes once:
        </Text>
      </View>

      {error ? <Banner tone="warning" message={error} /> : null}

      {guide.steps.map((step, index) => (
        <View key={step.title} style={styles.card}>
          <View style={styles.cardHeader}>
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{index + 1}</Text>
            </View>
            <Text style={styles.cardTitle}>{step.title}</Text>
          </View>
          <View style={styles.path}>
            {step.path.map((segment, i) => (
              <View key={`${segment}-${i}`} style={styles.segmentRow}>
                {i > 0 ? <Ionicons name="chevron-forward" size={16} color={colors.textMuted} /> : null}
                <Text style={[styles.segment, i === step.path.length - 1 && styles.segmentFinal]}>{segment}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.cardBody}>{step.detail}</Text>
        </View>
      ))}

      {!openedSettings ? (
        <Text style={styles.hint}>Tap &quot;Open App Settings&quot; first — Continue unlocks when you come back.</Text>
      ) : null}
    </FormScreen>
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
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  badge: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    backgroundColor: colors.brand,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { ...typography.label, color: colors.onBrand },
  cardTitle: { ...typography.heading, color: colors.text, flex: 1 },
  path: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.xxs },
  segmentRow: { flexDirection: "row", alignItems: "center", gap: spacing.xxs },
  segment: { ...typography.bodyStrong, color: colors.text },
  segmentFinal: { color: colors.brand },
  cardBody: { ...typography.body, color: colors.textMuted },
  hint: { ...typography.caption, color: colors.textMuted, textAlign: "center" },
});
