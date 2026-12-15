import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { useSinglePress } from "../../../hooks/use-single-press";
import { trackerRuntime } from "../../../services/runtime";
import { colors, radii, spacing, typography } from "../../../theme/tokens";
import { TrackerInputError } from "../engine";
import { runSniperPingForEntity, SniperAbortedError } from "../sniper-runner";
import { VisitExecutionInputError, type PassedSniperRun } from "../submit-visit";
import { sniperOutcomeCopy, TRACKER_COPY, type SniperOutcomeCopy, type SniperPurpose } from "../view-models";

const SUCCESS_HOLD_MS = 1200;

type Phase =
  | { kind: "IDLE" }
  | { kind: "VERIFYING" }
  | { kind: "BLOCKED"; copy: Extract<SniperOutcomeCopy, { kind: "BLOCKED" }> }
  | { kind: "FAILED"; message: string }
  | { kind: "SUCCESS"; title: string };

type Props = {
  pinId: string;
  entityId: string;
  purpose: SniperPurpose;
  submitLabel: string;
  /** The form above is not complete yet (e.g. no Did Not Meet reason). */
  disabled?: boolean;
  /**
   * Runs before the 10-second ping. Return false to keep the sheet on the form (validation errors) and skip GPS.
   * The visit payload must be ready for `onPassed` when this returns true.
   */
  beforePing?: () => boolean;
  /** Commits the resolution; runs only after the Sniper Ping passed. */
  onPassed: (run: PassedSniperRun) => Promise<void>;
  /** True while the Sniper Ping or the commit is running, so the host can ignore an accidental scrim tap. */
  onBusyChange?: (busy: boolean) => void;
  /** Called after the success confirmation was shown, or when a closed visit can only be left. */
  onDone: () => void;
};

/**
 * Submit button that runs the 10-second Sniper Ping first. The GPS listener belongs to an AbortController that is
 * aborted on unmount (sheet closed, Back, hub closed), so no listener ever outlives the panel.
 */
export function SniperSubmitPanel({ pinId, entityId, purpose, submitLabel, disabled = false, beforePing, onPassed, onBusyChange, onDone }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: "IDLE" });
  const controller = useRef<AbortController | null>(null);
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busyListener = useRef(onBusyChange);
  const busy = phase.kind === "VERIFYING";

  useEffect(() => {
    busyListener.current = onBusyChange;
  });

  useEffect(() => {
    busyListener.current?.(busy);
  }, [busy]);

  useEffect(
    () => () => {
      controller.current?.abort();
      if (doneTimer.current) clearTimeout(doneTimer.current);
      busyListener.current?.(false);
    },
    [],
  );

  const submit = useSinglePress(async () => {
    if (beforePing && !beforePing()) return;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setPhase({ kind: "VERIFYING" });
    try {
      const run = await runSniperPingForEntity(trackerRuntime, pinId, entityId, { signal: abort.signal });
      if (abort.signal.aborted) return;
      const copy = sniperOutcomeCopy(run.evaluation, purpose);
      if (!run.evaluation.allowed || copy.kind === "BLOCKED") {
        if (copy.kind === "BLOCKED") setPhase({ kind: "BLOCKED", copy });
        return;
      }
      await onPassed({ evaluation: run.evaluation, fix: run.fix });
      if (abort.signal.aborted) return;
      setPhase({ kind: "SUCCESS", title: copy.title });
      doneTimer.current = setTimeout(onDone, SUCCESS_HOLD_MS);
    } catch (err) {
      if (err instanceof SniperAbortedError || abort.signal.aborted) return;
      const message =
        err instanceof TrackerInputError || err instanceof VisitExecutionInputError ? err.message : "Couldn't save this visit. Try again.";
      setPhase({ kind: "FAILED", message });
    }
  });

  if (phase.kind === "SUCCESS") {
    return (
      <View style={[styles.card, styles.success]} accessibilityRole="alert" accessibilityLiveRegion="polite">
        <Ionicons name="checkmark-circle" size={22} color={colors.status.success.fg} />
        <Text style={[styles.cardTitle, { color: colors.status.success.fg }]}>{phase.title}</Text>
      </View>
    );
  }

  const blocked = phase.kind === "BLOCKED" ? phase.copy : null;
  const closedForGood = blocked !== null && !blocked.canRetry;
  return (
    <View style={styles.wrapper}>
      {blocked || phase.kind === "FAILED" ? (
        <View style={[styles.card, styles.error]} accessibilityRole="alert" accessibilityLiveRegion="assertive">
          <Ionicons name="alert-circle" size={22} color={colors.status.error.fg} />
          <View style={styles.cardText}>
            <Text style={[styles.cardTitle, { color: colors.status.error.fg }]}>{blocked ? blocked.title : "Not saved"}</Text>
            <Text style={styles.cardMessage}>{blocked ? blocked.message : phase.kind === "FAILED" ? phase.message : ""}</Text>
          </View>
        </View>
      ) : null}
      {closedForGood ? (
        <Button label="Close" variant="tint" onPress={onDone} />
      ) : (
        <Button
          variant="field"
          label={phase.kind === "VERIFYING" ? TRACKER_COPY.verifying : phase.kind === "IDLE" ? submitLabel : "Try Again"}
          loading={phase.kind === "VERIFYING"}
          disabled={disabled}
          leadingIcon={phase.kind === "IDLE" ? "locate-outline" : "refresh-outline"}
          onPress={submit}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.sm },
  card: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1 },
  success: { backgroundColor: colors.status.success.bg, borderColor: colors.status.success.border, alignItems: "center" },
  error: { backgroundColor: colors.status.error.bg, borderColor: colors.status.error.border },
  cardText: { flex: 1, gap: spacing.xxs },
  cardTitle: { ...typography.cardTitle },
  cardMessage: { ...typography.body, color: colors.text },
});
