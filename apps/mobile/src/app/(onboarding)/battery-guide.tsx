import * as Application from "expo-application";
import * as Device from "expo-device";
import * as IntentLauncher from "expo-intent-launcher";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Linking, StyleSheet, Text } from "react-native";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { FormScreen } from "../../components/form-screen";
import { NumberedRow, SettingsPath, SetupCard, SetupHero, StepIndicator } from "../../components/setup-ui";
import { getBatteryGuideForDevice, type BatteryOem } from "../../permissions/battery-oem";
import { useSession } from "../../session/session-context";
import { colors, typography } from "../../theme/tokens";

const OEM_SHORT_NAME: Record<BatteryOem, string> = {
  XIAOMI: "Xiaomi",
  VIVO: "Vivo",
  OPPO_FAMILY: "OPPO",
  SAMSUNG: "Samsung",
  GENERIC: "App",
};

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

  const openLabel = guide.oem === "GENERIC" ? "Open Battery Settings" : `Open ${OEM_SHORT_NAME[guide.oem]} Battery Settings`;

  return (
    <FormScreen
      footer={
        <>
          <Button label={openLabel} variant={openedSettings ? "secondary" : "primary"} onPress={openSettings} />
          <Button
            label="I've Enabled It — Continue"
            variant={openedSettings ? "primary" : "secondary"}
            onPress={finish}
            disabled={!openedSettings}
            loading={saving}
            accessibilityHint={openedSettings ? undefined : "Open battery settings first"}
          />
        </>
      }
    >
      <StepIndicator step={2} total={2} label="Battery Reliability" />

      <SetupHero icon="battery-charging-outline" title="Keep Dravya running">
        {guide.label} phones can stop apps in the background to save battery. That would pause your route tracking
        while the phone is in your pocket. Set Dravya to <Text style={styles.strong}>&quot;Unrestricted&quot;</Text>{" "}
        once so active routes never stop.
      </SetupHero>

      {error ? <Banner tone="warning" message={error} /> : null}

      <SetupCard title={`${guide.label} settings`}>
        {guide.steps.map((step, index) => (
          <NumberedRow key={step.title} n={index + 1} title={step.title}>
            <SettingsPath segments={step.path} />
            <Text style={styles.detail}>{step.detail}</Text>
          </NumberedRow>
        ))}
      </SetupCard>

      {!openedSettings ? (
        <Text style={styles.hint}>Tap &quot;{openLabel}&quot; first. Continue unlocks when you come back.</Text>
      ) : null}
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  strong: { fontWeight: "700", color: colors.text },
  detail: { ...typography.body, color: colors.textSecondary, marginTop: 2 },
  hint: { ...typography.caption, color: colors.textMuted, textAlign: "center" },
});
