import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { SheetModal } from "../../../components/sheet-modal";
import { useSinglePress } from "../../../hooks/use-single-press";
import { spacing } from "../../../theme/tokens";
import { TrackerInputError } from "../engine";
import { composeReason, DIVERT_REASONS, TRACKER_COPY } from "../view-models";
import { ReasonPicker } from "./reason-picker";

type FormProps = {
  /** trackerRuntime.divertStop(reason): every unfinished doctor / chemist on the stop becomes MR_DIVERTED. */
  onSubmit: (reason: string) => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  onDone: () => void;
};

/** Reason form shared by the Divert Stop sheet and the Modal Hub's Divert Remaining page. */
export function FormalDivertForm({ onSubmit, onBusyChange, onDone }: FormProps) {
  const [choice, setChoice] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reason = composeReason(choice, note);

  const submit = useSinglePress(async () => {
    if (!reason.ok) return;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      await onSubmit(reason.reason);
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
      {error ? <Banner tone="danger" message={error} /> : null}
      <Button label="Divert Remaining Visits" leadingIcon="return-up-forward-outline" onPress={submit} loading={busy} disabled={!reason.ok} />
    </View>
  );
}

type SheetProps = { stopNumber: number; onSubmit: (reason: string) => Promise<void>; onClose: () => void; onDiverted: () => void };

/** Divert Stop from the active stop card, before (or without) arriving. Mounted only while open. */
export function FormalDivertSheet({ stopNumber, onSubmit, onClose, onDiverted }: SheetProps) {
  const [busy, setBusy] = useState(false);
  return (
    <SheetModal visible title={`Divert Stop ${stopNumber}`} onClose={busy ? () => undefined : onClose}>
      <FormalDivertForm onSubmit={onSubmit} onBusyChange={setBusy} onDone={onDiverted} />
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.md },
});
