import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { SheetModal } from "../../../components/sheet-modal";
import { useSinglePress } from "../../../hooks/use-single-press";
import { spacing } from "../../../theme/tokens";
import { TrackerInputError } from "../engine";
import { composeReason, DIVERT_REASONS, divertCtaLabel, TRACKER_COPY, type DivertTargets } from "../view-models";
import { DivertTargetPicker } from "./divert-target-picker";
import { ReasonPicker } from "./reason-picker";

type FormProps = {
  /** Where to go after diverting (buildDivertTargetOptions); with no options left the picker is hidden. */
  targets: DivertTargets;
  /** trackerRuntime.divertStop(reason, nextStopId): unfinished doctors / chemists become MR_DIVERTED, then the target is armed. */
  onSubmit: (reason: string, nextStopId: string | undefined) => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  onDone: () => void;
};

/** Reason + next-target form shared by the Divert sheet and the Modal Hub's Divert Remaining page. */
export function FormalDivertForm({ targets, onSubmit, onBusyChange, onDone }: FormProps) {
  const [choice, setChoice] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [nextStopId, setNextStopId] = useState<string | null>(targets.defaultStopId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reason = composeReason(choice, note);
  const target = targets.options.find((option) => option.stopId === nextStopId) ?? null;

  const submit = useSinglePress(async () => {
    if (!reason.ok) return;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      await onSubmit(reason.reason, target?.stopId);
      onBusyChange?.(false);
      onDone();
    } catch (err) {
      setError(err instanceof TrackerInputError ? err.message : "Couldn't divert this stop. Try again.");
      setBusy(false);
      onBusyChange?.(false);
    }
  });

  return (
    <View style={styles.wrapper}>
      <Banner tone="info" message={TRACKER_COPY.divertReassurance} />
      <ReasonPicker
        label="Reason"
        options={DIVERT_REASONS}
        choice={choice}
        onChoice={setChoice}
        note={note}
        onNote={setNote}
        error={choice !== null && !reason.ok ? reason.error : null}
        disabled={busy}
      />
      {targets.options.length > 0 ? (
        <DivertTargetPicker options={targets.options} allowNoTarget={targets.allowNoTarget} value={target?.stopId ?? null} onChange={setNextStopId} disabled={busy} />
      ) : null}
      {error ? <Banner tone="danger" message={error} /> : null}
      <Button
        label={divertCtaLabel(target)}
        variant="field"
        leadingIcon={target ? "navigate" : "return-up-forward-outline"}
        onPress={submit}
        loading={busy}
        disabled={!reason.ok}
      />
    </View>
  );
}

type SheetProps = {
  /** Real name of the stop being diverted. */
  stopLabel: string;
  targets: DivertTargets;
  onSubmit: (reason: string, nextStopId: string | undefined) => Promise<void>;
  onClose: () => void;
  onDiverted: () => void;
};

/** Divert from the route sheet, before (or without) arriving. Mounted only while open. */
export function FormalDivertSheet({ stopLabel, targets, onSubmit, onClose, onDiverted }: SheetProps) {
  const [busy, setBusy] = useState(false);
  return (
    <SheetModal visible title={`Divert · ${stopLabel}`} onClose={busy ? () => undefined : onClose}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <FormalDivertForm targets={targets} onSubmit={onSubmit} onBusyChange={setBusy} onDone={onDiverted} />
      </ScrollView>
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.md },
  scroll: { paddingBottom: spacing.xs },
});
