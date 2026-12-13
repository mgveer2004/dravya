import { EOD_NOTE_MAX_LENGTH } from "@dravya/shared";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { TextField } from "../../../components/text-field";
import { useSinglePress } from "../../../hooks/use-single-press";
import { spacing } from "../../../theme/tokens";
import { TrackerInputError } from "../engine";
import { TRACKER_COPY, type RouteSummaryCounts } from "../view-models";
import { PopupModal } from "./popup-modal";
import { RouteSummaryGrid } from "./route-summary-grid";

type Props = {
  counts: RouteSummaryCounts;
  onCancel: () => void;
  /** trackerRuntime.endRoute(note): refuses a note under 5 characters, else closes unfinished work, stops every sensor and flushes. */
  onConfirm: (eodNote: string) => Promise<void>;
  onEnded: () => void;
};

/** End Route confirmation: today's counts, the mandatory day note for the ASM and the end-of-day reassurance. Mounted only while open. */
export function EndRouteModal({ counts, onCancel, onConfirm, onEnded }: Props) {
  const [note, setNote] = useState("");
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = useSinglePress(async () => {
    setEnding(true);
    setError(null);
    try {
      await onConfirm(note);
      onEnded();
    } catch (err) {
      setError(err instanceof TrackerInputError ? err.message : "Couldn't end the route. Try again.");
      setEnding(false);
    }
  });

  return (
    <PopupModal visible title="End today's route?" onRequestClose={ending ? undefined : onCancel}>
      <RouteSummaryGrid counts={counts} stage="BEFORE_END" />
      <TextField label="Note for your ASM" value={note} onChangeText={setNote} multiline maxLength={EOD_NOTE_MAX_LENGTH} editable={!ending} />
      <Banner tone="info" message={TRACKER_COPY.eodReassurance} />
      {error ? <Banner tone="danger" message={error} /> : null}
      <View style={styles.actions}>
        <Button label="Keep Tracking" variant="secondary" onPress={onCancel} disabled={ending} containerStyle={styles.flex} />
        <Button label={ending ? "Ending…" : "End Route"} onPress={confirm} loading={ending} containerStyle={styles.flex} />
      </View>
    </PopupModal>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", gap: spacing.sm },
  flex: { flex: 1 },
});
