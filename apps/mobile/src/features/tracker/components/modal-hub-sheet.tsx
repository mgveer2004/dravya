import type { ChemistAuditExecution, DidNotMeetDetails, DoctorVisitExecution } from "@dravya/shared";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { RoutePlan } from "../../../api/read-models";
import { Button } from "../../../components/button";
import { useSinglePress } from "../../../hooks/use-single-press";
import { trackerRuntime } from "../../../services/runtime";
import { colors, fontScale, getScreenPadding, radii, shadows, spacing, touchTarget, typography } from "../../../theme/tokens";
import { StickyFooter, VISIT_CARD_BORDER, VISIT_MUTED_SLATE, type VisitSheetChrome } from "../../visits/components/visit-form-ui";
import type { TrackerConfig } from "../config";
import { expoDeviceClock } from "../expo-adapters";
import { commitVisitResolution, type PassedSniperRun } from "../submit-visit";
import type { TrackerEntity, TrackerState } from "../types";
import { useModalHubClockTick } from "../use-tracker-snapshot";
import {
  buildDivertTargetOptions,
  buildModalHubViewModel,
  buildStopAdvanceMessage,
  pinWatermarkDistanceM,
  type HubRow,
} from "../view-models";
import { DidNotMeetSheet } from "./did-not-meet-sheet";
import { FormalDivertForm } from "./formal-divert-sheet";
import { HubEntityList } from "./hub-entity-list";
import { VisitCheckInSheet } from "./visit-checkin-sheet";

type Page = { kind: "LIST" } | { kind: "VISIT"; row: HubRow } | { kind: "DID_NOT_MEET"; row: HubRow } | { kind: "DIVERT" };

const EMPTY_CHROME: VisitSheetChrome = { subtitle: null, progress: null, onBack: null };

type Props = {
  state: TrackerState;
  config: TrackerConfig;
  nowMonotonicMs: number;
  plan: RoutePlan | null;
  onClose: () => void;
  /** The stop the hub was opened for finished (or the route ended); the hub is closing with this message. */
  onStopFinished: (message: string | null) => void;
};

function stopDoctorsOf(entities: readonly TrackerEntity[]): { id: string; name: string }[] {
  return entities.flatMap((entity) =>
    entity.targetType === "DOCTOR" && entity.subjectId ? [{ id: entity.subjectId, name: entity.name?.trim() || "Doctor" }] : [],
  );
}

function entityVisitContext(state: TrackerState, entityId: string) {
  for (const stop of state.stops) {
    const entity = stop.entities.find((candidate) => candidate.entityId === entityId);
    if (!entity) continue;
    return {
      subjectId: entity.subjectId,
      arrivedAtMs: stop.arrivedAt?.wallMs ?? null,
      watermarkDistanceM: pinWatermarkDistanceM(state, stop, entity.pinId),
      isLinkedChemist: entity.isLinkedChemist,
      stopDoctors: stopDoctorsOf(stop.entities),
    };
  }
  return {
    subjectId: null,
    arrivedAtMs: null,
    watermarkDistanceM: null,
    isLinkedChemist: false,
    stopDoctors: [] as { id: string; name: string }[],
  };
}

/**
 * Check-in hub for the arrived stop. Visit, Did Not Meet and Divert Remaining open as pages inside this one sheet
 * with a single unified top header bar and slim emerald progress indicator. Mounted only while open, so its 1-second
 * doorstep clock stops on close. That clock re-renders nothing by itself: the visible countdown ticks inside
 * HubEntityList, and the sheet re-renders only when the tracker publishes a real change.
 */
export function ModalHubSheet({ state, config, nowMonotonicMs, plan, onClose, onStopFinished }: Props) {
  useModalHubClockTick(true);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  const listMaxHeight = Math.max(240, Math.round(height * 0.56));
  const [page, setPage] = useState<Page>({ kind: "LIST" });
  const [busy, setBusy] = useState(false);
  const [visitChrome, setVisitChrome] = useState<VisitSheetChrome>(EMPTY_CHROME);
  const [openedStopId] = useState(state.activeStopId);
  const finishedListener = useRef(onStopFinished);
  const reported = useRef(false);
  const hub = useMemo(() => buildModalHubViewModel(state, config, nowMonotonicMs, plan), [state, config, nowMonotonicMs, plan]);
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

  const toList = useCallback(() => {
    setVisitChrome(EMPTY_CHROME);
    setPage({ kind: "LIST" });
  }, []);
  const openVisit = useCallback((row: HubRow) => setPage({ kind: "VISIT", row }), []);
  const openDidNotMeet = useCallback((row: HubRow) => setPage({ kind: "DID_NOT_MEET", row }), []);

  const handleHeaderBack = useSinglePress(() => {
    if (busy) return;
    if (page.kind === "VISIT" && visitChrome.onBack) {
      visitChrome.onBack();
      return;
    }
    toList();
  });

  const openDivert = useSinglePress(() => setPage({ kind: "DIVERT" }));

  const requestClose = () => {
    if (!busy) onClose();
  };

  const handleHardwareBack = () => {
    if (busy) return;
    if (page.kind === "VISIT" && visitChrome.onBack) {
      visitChrome.onBack();
      return;
    }
    if (page.kind !== "LIST") {
      toList();
      return;
    }
    onClose();
  };

  const title =
    page.kind === "VISIT"
      ? "Log Visit"
      : page.kind === "DID_NOT_MEET"
        ? "Did Not Meet"
        : page.kind === "DIVERT"
          ? "Divert Remaining"
          : hub.title || "Check-In";

  const subtitle =
    page.kind === "VISIT" ? visitChrome.subtitle : page.kind === "DID_NOT_MEET" ? page.row.name : null;

  const progress = page.kind === "VISIT" ? visitChrome.progress : null;
  const expanded = page.kind === "VISIT" || page.kind === "DID_NOT_MEET";
  const showBack = page.kind !== "LIST";

  const visitEntityId = page.kind === "VISIT" || page.kind === "DID_NOT_MEET" ? page.row.entityId : null;
  const visit = useMemo(() => (visitEntityId ? entityVisitContext(state, visitEntityId) : null), [state, visitEntityId]);
  const commit = useMemo(() => {
    if (!visitEntityId) return null;
    const entityId = visitEntityId;
    return {
      doctor: (run: PassedSniperRun, doctorVisitExecution: DoctorVisitExecution) =>
        commitVisitResolution(trackerRuntime, expoDeviceClock, { entityId, outcome: run.evaluation.mode, run, doctorVisitExecution }),
      chemist: (run: PassedSniperRun, chemistAuditExecution: ChemistAuditExecution) =>
        commitVisitResolution(trackerRuntime, expoDeviceClock, { entityId, outcome: run.evaluation.mode, run, chemistAuditExecution }),
      didNotMeet: (run: PassedSniperRun, didNotMeetDetails: DidNotMeetDetails) =>
        commitVisitResolution(trackerRuntime, expoDeviceClock, { entityId, outcome: "DID_NOT_MEET", run, didNotMeetDetails }),
    };
  }, [visitEntityId]);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={handleHardwareBack} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.scrim} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <Pressable style={styles.fill} onPress={requestClose} accessibilityRole="button" accessibilityLabel={`Close ${title}`} />
        <View style={[styles.sheet, expanded && styles.sheetExpanded]}>
          <View style={styles.headerChrome}>
            <View style={styles.grabber} />
            <View style={[styles.headerRow, { paddingHorizontal: showBack ? Math.max(8, gutter - 10) : gutter }]}>
              {showBack ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={page.kind === "VISIT" && visitChrome.onBack ? "Back to Step 1" : "Back to stop"}
                  disabled={busy}
                  onPress={handleHeaderBack}
                  style={({ pressed }) => [styles.iconHit, busy && styles.disabled, pressed && styles.pressed]}
                >
                  <Ionicons name="arrow-back" size={22} color={colors.text} />
                </Pressable>
              ) : null}

              <View style={styles.titleBlock}>
                <Text style={styles.title} numberOfLines={1} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
                  {title}
                </Text>
                {subtitle ? (
                  <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                    {subtitle}
                  </Text>
                ) : null}
              </View>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Close ${title}`}
                disabled={busy}
                onPress={requestClose}
                style={({ pressed }) => [styles.iconHit, busy && styles.disabled, pressed && styles.pressed]}
              >
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </Pressable>
            </View>

            {progress !== null ? (
              <View style={styles.progressTrack} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <View style={[styles.progressFill, { width: `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%` }]} />
              </View>
            ) : (
              <View style={styles.headerDivider} />
            )}
          </View>

          {page.kind === "VISIT" && visit && commit ? (
            <VisitCheckInSheet
              row={page.row}
              routePlanId={state.routePlanId}
              subjectId={visit.subjectId}
              arrivedAtMs={visit.arrivedAtMs}
              watermarkDistanceM={visit.watermarkDistanceM}
              jointVisit={plan?.is_joint_visit_day === true}
              isLinkedChemist={visit.isLinkedChemist}
              stopDoctors={visit.stopDoctors}
              onCommitDoctor={commit.doctor}
              onCommitChemist={commit.chemist}
              onBusyChange={setBusy}
              onChromeChange={setVisitChrome}
              onDone={toList}
            />
          ) : null}

          {page.kind === "DID_NOT_MEET" && commit ? (
            <DidNotMeetSheet
              row={page.row}
              onCommit={commit.didNotMeet}
              onBusyChange={setBusy}
              onDone={toList}
            />
          ) : null}

          {page.kind === "LIST" ? (
            <>
              <ScrollView
                style={{ maxHeight: listMaxHeight }}
                contentContainerStyle={[styles.listContent, { paddingHorizontal: gutter }]}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                <HubEntityList state={state} config={config} plan={plan} onLogVisit={openVisit} onDidNotMeet={openDidNotMeet} />
              </ScrollView>
              {hub.hasUnresolvedEntities ? (
                <StickyFooter>
                  <Button label="Divert Remaining" variant="tint" leadingIcon="swap-horizontal-outline" onPress={openDivert} />
                </StickyFooter>
              ) : (
                <View style={{ height: Math.max(insets.bottom, spacing.md) }} />
              )}
            </>
          ) : null}

          {page.kind === "DIVERT" ? (
            <ScrollView
              style={{ maxHeight: listMaxHeight }}
              contentContainerStyle={[
                styles.divertContent,
                { paddingHorizontal: gutter, paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.xs },
              ]}
              keyboardShouldPersistTaps="handled"
              automaticallyAdjustKeyboardInsets
              showsVerticalScrollIndicator={false}
            >
              <FormalDivertForm
                targets={buildDivertTargetOptions(state, plan)}
                onSubmit={(reason, nextStopId) => trackerRuntime.divertStop(reason, nextStopId)}
                onBusyChange={setBusy}
                onDone={toList}
              />
            </ScrollView>
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: colors.scrim, justifyContent: "flex-end" },
  fill: { flex: 1, minHeight: 28 },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: colors.borderModal,
    maxHeight: "82%",
    flexShrink: 1,
    overflow: "hidden",
    ...shadows.modal,
  },
  sheetExpanded: { maxHeight: "93%" },
  headerChrome: {
    flexShrink: 0,
    backgroundColor: colors.surface,
    paddingTop: spacing.xs,
  },
  grabber: {
    alignSelf: "center",
    width: 40,
    height: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.borderInput,
    marginBottom: spacing.xxs,
  },
  headerRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingBottom: spacing.xs,
  },
  iconHit: {
    width: touchTarget.min,
    height: touchTarget.min,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.pill,
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  title: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "700",
    letterSpacing: -0.2,
    color: colors.text,
  },
  subtitle: {
    ...typography.caption,
    color: VISIT_MUTED_SLATE,
  },
  progressTrack: {
    height: 3,
    backgroundColor: VISIT_CARD_BORDER,
    overflow: "hidden",
  },
  progressFill: {
    height: 3,
    backgroundColor: colors.field.primary,
  },
  headerDivider: {
    height: 1,
    backgroundColor: VISIT_CARD_BORDER,
  },
  listContent: {
    gap: spacing.sm,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  divertContent: {
    paddingTop: spacing.sm,
  },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.72 },
});
