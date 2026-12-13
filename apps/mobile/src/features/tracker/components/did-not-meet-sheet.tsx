import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors, spacing, typography } from "../../../theme/tokens";
import type { PassedSniperRun } from "../submit-visit";
import { CHEMIST_DID_NOT_MEET_REASONS, composeReason, DOCTOR_DID_NOT_MEET_REASONS, type HubRow } from "../view-models";
import { ReasonPicker } from "./reason-picker";
import { SniperSubmitPanel } from "./sniper-submit-panel";

type Props = {
  row: HubRow;
  onCommit: (run: PassedSniperRun, reason: string) => Promise<void>;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
};

/** Did Not Meet page of the Modal Hub: a required reason, then the same Sniper Ping proof as a visit. */
export function DidNotMeetSheet({ row, onCommit, onBusyChange, onDone }: Props) {
  const [choice, setChoice] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const reason = composeReason(choice, note);

  return (
    <View style={styles.wrapper}>
      <Text style={styles.name} numberOfLines={2}>
        {row.name}
      </Text>
      <ReasonPicker
        label="Why couldn't you meet?"
        options={row.isChemist ? CHEMIST_DID_NOT_MEET_REASONS : DOCTOR_DID_NOT_MEET_REASONS}
        choice={choice}
        onChoice={setChoice}
        note={note}
        onNote={setNote}
        error={choice !== null && !reason.ok ? reason.error : null}
        disabled={busy}
      />
      <SniperSubmitPanel
        pinId={row.pinId}
        entityId={row.entityId}
        purpose="DID_NOT_MEET"
        submitLabel="Submit Did Not Meet"
        disabled={!reason.ok}
        onPassed={(run) => (reason.ok ? onCommit(run, reason.reason) : Promise.reject(new Error(reason.error)))}
        onBusyChange={(next) => {
          setBusy(next);
          onBusyChange(next);
        }}
        onDone={onDone}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.md },
  name: { ...typography.heading, color: colors.text },
});
