import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { useSinglePress } from "../../../hooks/use-single-press";
import { spacing } from "../../../theme/tokens";
import { TRACKER_COPY, type RouteSummaryCounts } from "../view-models";
import { PopupModal } from "./popup-modal";
import { RouteSummaryGrid } from "./route-summary-grid";

type Props = {
  counts: RouteSummaryCounts;
  onCancel: () => void;
  /** trackerRuntime.endRoute(): closes unfinished work as EOD_AUTO_DIVERT, stops every sensor and flushes the outbox. */
  onConfirm: () => Promise<void>;
  onEnded: () => void;
};

/** End Route confirmation: today's counts plus the end-of-day reassurance. Mounted only while open. */
export function EndRouteModal({ counts, onCancel, onConfirm, onEnded }: Props) {
  const [ending, setEnding] = useState(false);
  const [failed, setFailed] = useState(false);

  const confirm = useSinglePress(async () => {
    setEnding(true);
    setFailed(false);
    try {
      await onConfirm();
      onEnded();
    } catch {
      setFailed(true);
      setEnding(false);
    }
  });

  return (
    <PopupModal visible title="End today's route?" onRequestClose={ending ? undefined : onCancel}>
      <RouteSummaryGrid counts={counts} stage="BEFORE_END" />
      <Banner tone="info" message={TRACKER_COPY.eodReassurance} />
      {failed ? <Banner tone="danger" message="Couldn't end the route. Try again." /> : null}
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
