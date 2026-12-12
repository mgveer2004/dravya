import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { ActivityIndicator, Alert, StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import { captureBestFix } from "../capture-pin-fix";
import { evaluatePinFix, MAX_PIN_ACCURACY_METERS, type PinCheck, type VerifiedPin } from "../gps-pin";
import { verifiedPinLabel } from "../live-pin";
import { LivePinPreviewMap } from "./live-pin-preview-map";

const ALERT_TITLE: Record<Extract<PinCheck, { ok: false }>["reason"], string> = {
  TOO_WEAK: "GPS signal too weak",
  MOCKED: "Mock location detected",
  OUT_OF_RANGE: "Location unavailable",
  UNAVAILABLE: "Location unavailable",
};

type Props = {
  hint: string;
  pin: VerifiedPin | null;
  onPinChange: (pin: VerifiedPin | null) => void;
  error?: string | null;
};

/**
 * Direct live GPS pin drop: reads a fresh fix and drops the pin on it only when accuracy is 20 m or better and the fix
 * is not mocked; otherwise it blocks with the exact Master Guide popup. The locked pin is shown on a read-only map and
 * can only be replaced by re-locking (never dragged). A failed re-lock clears the pin, so submit waits for a good fix.
 */
export function GpsPinField({ hint, pin, onPinChange, error }: Props) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const lock = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const check = evaluatePinFix(await captureBestFix(MAX_PIN_ACCURACY_METERS));
      if (check.ok) {
        onPinChange(check.pin);
        return;
      }
      onPinChange(null);
      setProblem(check.message);
      Alert.alert(ALERT_TITLE[check.reason], check.message);
    } catch {
      onPinChange(null);
      const message = "We could not read your location. Turn Location on, then try again.";
      setProblem(message);
      Alert.alert("Location unavailable", message);
    } finally {
      setBusy(false);
    }
  };

  const shown = problem ?? error ?? null;
  const iconColor = pin ? colors.goldText : colors.onAction;

  return (
    <View style={styles.group}>
      <Text style={styles.hint}>{hint}</Text>

      {pin ? (
        <>
          <LivePinPreviewMap pin={pin} />
          <View style={styles.verified} accessibilityLiveRegion="polite">
            <Ionicons name="checkmark-circle-outline" size={16} color={colors.status.success.fg} />
            <Text style={styles.verifiedText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {verifiedPinLabel(pin)}
            </Text>
          </View>
          <Text style={styles.caption}>Not on the entrance? Walk closer to the door and re-lock. The pin cannot be moved by hand.</Text>
        </>
      ) : null}

      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={pin ? "Re-lock live GPS" : "Lock live GPS pin"}
        accessibilityState={{ disabled: busy, busy }}
        disabled={busy}
        onPress={() => void lock()}
        style={[styles.button, pin !== null && styles.buttonSecondary]}
      >
        {busy ? <ActivityIndicator color={iconColor} /> : <Ionicons name={pin ? "refresh-outline" : "navigate-outline"} size={18} color={iconColor} />}
        <Text style={[styles.buttonLabel, pin !== null && styles.buttonLabelSecondary]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {busy ? "Reading GPS…" : pin ? "Re-lock Live GPS" : "Lock Live GPS Pin"}
        </Text>
      </PressableScale>

      {shown ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {shown}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: spacing.xs },
  hint: { ...typography.caption, color: colors.textSecondary },
  verified: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: radii.pill,
    borderWidth: 1,
    backgroundColor: colors.status.success.bg,
    borderColor: colors.status.success.border,
  },
  verifiedText: { flexShrink: 1, ...typography.label, ...tabularNums, color: colors.status.success.fg },
  caption: { ...typography.caption, color: colors.textMuted },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    height: 48,
    borderRadius: radii.md,
    backgroundColor: colors.action,
  },
  buttonSecondary: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.goldBorder },
  buttonLabel: { flexShrink: 1, ...typography.button, color: colors.onAction },
  buttonLabelSecondary: { color: colors.goldText },
  error: { ...typography.caption, color: colors.danger },
});
