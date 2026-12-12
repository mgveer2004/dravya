import { useCallback, useEffect, useState } from "react";
import { AppState, Linking, Platform, StyleSheet, Text } from "react-native";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { FormScreen } from "../../components/form-screen";
import { NumberedRow, SettingsPath, SetupCard, SetupHero, StepIndicator } from "../../components/setup-ui";
import {
  checkAlwaysOnLocationStatus,
  ensureAlwaysOnLocation,
  getAlwaysOnLocationBlocker,
  type AlwaysOnLocationStatus,
} from "../../permissions/location-guard";
import { useSession } from "../../session/session-context";
import { colors, typography } from "../../theme/tokens";

const SETTINGS_PATH =
  Platform.OS === "ios"
    ? ["Settings", "Dravya", "Location", "Always"]
    : ["Settings", "Permissions", "Location", "Allow all the time"];

/** Android also runs the battery step after this one; iOS has no battery guide. */
const TOTAL_STEPS = Platform.OS === "android" ? 2 : 1;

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
            <Button label="I've Enabled It — Continue" variant="secondary" onPress={recheck} />
          </>
        ) : (
          <Button
            label={status?.foregroundGranted ? "Allow All the Time" : "Grant Location Access"}
            onPress={request}
            loading={requesting}
          />
        )
      }
    >
      <StepIndicator step={1} total={TOTAL_STEPS} label="Location Access" />

      <SetupHero icon="navigate-outline" title="Allow location all the time">
        Dravya verifies each doctor and chemist visit with your location during your active route. It has to keep working
        when your phone is locked or in your pocket, so choose{" "}
        <Text style={styles.strong}>{Platform.OS === "ios" ? '"Always"' : '"Allow all the time"'}</Text>.
      </SetupHero>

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
          message="Dravya needs background location during your route. Change the permission to always allow."
        />
      ) : null}

      {needsSettings ? (
        <SetupCard title="Change it in Settings">
          <SettingsPath segments={SETTINGS_PATH} />
          <Text style={styles.note}>Dravya continues automatically as soon as you come back.</Text>
        </SetupCard>
      ) : (
        <SetupCard title="Two quick steps">
          <NumberedRow n={1} done={status?.foregroundGranted === true}>
            <Text style={styles.rowBody}>Allow location access for Dravya.</Text>
          </NumberedRow>
          <NumberedRow n={2} done={status?.backgroundGranted === true}>
            <Text style={styles.rowBody}>
              {Platform.OS === "ios" ? 'Then choose "Change to Always Allow".' : 'Then choose "Allow all the time".'}
            </Text>
          </NumberedRow>
        </SetupCard>
      )}
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  strong: { fontWeight: "700", color: colors.text },
  rowBody: { ...typography.body, color: colors.text },
  note: { ...typography.caption, color: colors.textSecondary },
});
