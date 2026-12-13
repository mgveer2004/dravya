import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { RoutePlan } from "../../../api/read-models";
import { Button } from "../../../components/button";
import { SheetModal } from "../../../components/sheet-modal";
import { useSinglePress } from "../../../hooks/use-single-press";
import { trackerRuntime } from "../../../services/runtime";
import { spacing } from "../../../theme/tokens";
import type { TrackerConfig } from "../config";
import { expoDeviceClock } from "../expo-adapters";
import { commitVisitResolution, type PassedSniperRun } from "../submit-visit";
import type { ResolveOutcome, TrackerState } from "../types";
import { useModalHubClockTick } from "../use-tracker-snapshot";
import { buildDivertTargetOptions, buildModalHubViewModel, buildStopAdvanceMessage, type HubRow } from "../view-models";
import { DidNotMeetSheet } from "./did-not-meet-sheet";
import { FormalDivertForm } from "./formal-divert-sheet";
import { HubEntityRow } from "./hub-entity-row";
import { VisitCheckInSheet } from "./visit-checkin-sheet";

type Page = { kind: "LIST" } | { kind: "VISIT"; row: HubRow } | { kind: "DID_NOT_MEET"; row: HubRow } | { kind: "DIVERT" };

type Props = {
  state: TrackerState;
  config: TrackerConfig;
  nowMonotonicMs: number;
  plan: RoutePlan | null;
  onClose: () => void;
  /** The stop the hub was opened for finished (or the route ended); the hub is closing with this message. */
  onStopFinished: (message: string | null) => void;
};

const commit = (entityId: string, outcome: ResolveOutcome, run: PassedSniperRun, didNotMeetReason?: string) =>
  commitVisitResolution(trackerRuntime, expoDeviceClock, { entityId, outcome, run, didNotMeetReason });

/**
 * Check-in hub for the arrived stop. Visit, Did Not Meet and Divert Remaining open as pages inside this one sheet
 * (never a second stacked Modal, which iOS drops). Mounted only while open, so its 1-second doorstep clock stops on close.
 */
export function ModalHubSheet({ state, config, nowMonotonicMs, plan, onClose, onStopFinished }: Props) {
  useModalHubClockTick(true);
  const [page, setPage] = useState<Page>({ kind: "LIST" });
  const [busy, setBusy] = useState(false);
  const [openedStopId] = useState(state.activeStopId);
  const finishedListener = useRef(onStopFinished);
  const reported = useRef(false);
  const hub = buildModalHubViewModel(state, config, nowMonotonicMs, plan);
  const stopFinished = state.status !== "TRACKING" || state.activeStopId !== openedStopId;

  useEffect(() => {
    finishedListener.current = onStopFinished;
  });

  // Waits for the success confirmation on a sub-page to finish before leaving.
  useEffect(() => {
    if (reported.current || page.kind !== "LIST" || !stopFinished) return;
    reported.current = true;
    finishedListener.current(openedStopId ? buildStopAdvanceMessage(state, openedStopId, plan) : null);
  }, [page.kind, stopFinished, state, openedStopId, plan]);

  const toList = () => setPage({ kind: "LIST" });
  const back = useSinglePress(toList);
  const openDivert = useSinglePress(() => setPage({ kind: "DIVERT" }));
  const requestClose = () => {
    if (!busy) onClose();
  };

  const title =
    page.kind === "VISIT"
      ? "Log Visit"
      : page.kind === "DID_NOT_MEET"
        ? "Did Not Meet"
        : page.kind === "DIVERT"
          ? "Divert Remaining"
          : hub.title || "Check-In";

  return (
    <SheetModal visible title={title} onClose={requestClose}>
      {page.kind !== "LIST" ? (
        <View style={styles.backRow}>
          <Button label="Back to stop" variant="link" leadingIcon="chevron-back" onPress={back} disabled={busy} />
        </View>
      ) : null}
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {page.kind === "LIST"
          ? hub.rows.map((row) => (
              <HubEntityRow
                key={row.entityId}
                row={row}
                onLogVisit={(selected) => setPage({ kind: "VISIT", row: selected })}
                onDidNotMeet={(selected) => setPage({ kind: "DID_NOT_MEET", row: selected })}
              />
            ))
          : null}
        {page.kind === "VISIT" ? (
          <VisitCheckInSheet
            row={page.row}
            facility={page.row.facility}
            onCommit={(run) => commit(page.row.entityId, run.evaluation.mode, run)}
            onBusyChange={setBusy}
            onDone={toList}
          />
        ) : null}
        {page.kind === "DID_NOT_MEET" ? (
          <DidNotMeetSheet row={page.row} onCommit={(run, reason) => commit(page.row.entityId, "DID_NOT_MEET", run, reason)} onBusyChange={setBusy} onDone={toList} />
        ) : null}
        {page.kind === "DIVERT" ? (
          <FormalDivertForm
            targets={buildDivertTargetOptions(state, plan)}
            onSubmit={(reason, nextStopId) => trackerRuntime.divertStop(reason, nextStopId)}
            onBusyChange={setBusy}
            onDone={toList}
          />
        ) : null}
      </ScrollView>
      {page.kind === "LIST" && hub.hasUnresolvedEntities ? (
        <Button label="Divert Remaining" variant="tint" leadingIcon="swap-horizontal-outline" onPress={openDivert} />
      ) : null}
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  backRow: { alignItems: "flex-start", marginTop: -spacing.xs },
  content: { gap: spacing.sm, paddingBottom: spacing.xs },
});
