import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { SheetModal } from "../../../components/sheet-modal";
import { useSinglePress } from "../../../hooks/use-single-press";
import { spacing } from "../../../theme/tokens";
import { TrackerInputError } from "../engine";
import { TRACKER_COPY, validateEodNote, type RouteSummaryCounts } from "../view-models";
import { EodNoteField } from "./eod-note-field";
import { RouteSummaryGrid } from "./route-summary-grid";

type Props = {
  counts: RouteSummaryCounts;
  onCancel: () => void;
  /** trackerRuntime.endRoute(note): refuses a note under 5 characters, else closes unfinished work, stops every sensor and flushes. */
  onConfirm: (eodNote: string) => Promise<void>;
  onEnded: () => void;
};

/** End Route: today's counts, the end-of-day reassurance and the mandatory day note for the ASM. Mounted only while open. */
export function EndRouteModal({ counts, onCancel, onConfirm, onEnded }: Props) {
  const [note, setNote] = useState("");
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = validateEodNote(note);

  const confirm = useSinglePress(async () => {
    if (!check.isValid) return;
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
    <SheetModal visible title="End today's route?" onClose={ending ? () => undefined : onCancel}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <RouteSummaryGrid counts={counts} stage="BEFORE_END" />
        <Banner tone="info" message={TRACKER_COPY.eodReassurance} />
        <EodNoteField value={note} onChange={setNote} editable={!ending} />
        {error ? <Banner tone="danger" message={error} /> : null}
      </ScrollView>
      <View style={styles.actions}>
        <Button label="Keep Tracking" variant="tint" onPress={onCancel} disabled={ending} containerStyle={styles.flex} dense />
        <Button
          label={ending ? "Ending…" : "End Route"}
          variant="danger"
          leadingIcon="flag-outline"
          onPress={confirm}
          loading={ending}
          disabled={!check.isValid}
          containerStyle={styles.flex}
          dense
        />
      </View>
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.md, paddingBottom: spacing.xs },
  actions: { flexDirection: "row", gap: spacing.sm },
  flex: { flex: 1 },
});
