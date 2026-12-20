import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { useToast } from "../../components/toast";
import { ActiveStopSheet } from "../../features/tracker/components/active-stop-sheet";
import { LiveRouteHeader } from "../../features/tracker/components/live-route-header";
import { LiveRouteMap } from "../../features/tracker/components/live-route-map";
import { LiveRouteOverlays, type LiveRouteOverlay } from "../../features/tracker/components/live-route-overlays";
import { LocationRequiredModal } from "../../features/tracker/components/location-required-modal";
import { TrackerInputError } from "../../features/tracker/engine";
import { useLocationGate } from "../../features/tracker/use-location-gate";
import { useTodayRoutePlan } from "../../features/tracker/use-today-route-plan";
import { useTrackerEvents, useTrackerView } from "../../features/tracker/use-tracker-snapshot";
import { useAfterTransition } from "../../hooks/use-after-transition";
import { buildEndRouteSummary, buildLiveRouteViewModel, deriveTrackerFeedback, headingToCopy } from "../../features/tracker/view-models";
import { trackerRuntime } from "../../services/runtime";
import { colors, spacing, typography } from "../../theme/tokens";

/** Live Route: full-bleed map, floating header and the draggable stop sheet. Every rule runs in trackerRuntime; this screen only renders it. */
export default function LiveRoute() {
  const router = useRouter();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const { state, config, nowMonotonicMs, hydrated } = useTrackerView();
  const plan = useTodayRoutePlan();
  const [overlay, setOverlay] = useState<LiveRouteOverlay | null>(null);
  const [redAlert, setRedAlert] = useState<string[] | null>(null);
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const [topInset, setTopInset] = useState(0);
  const [sheetHeight, setSheetHeight] = useState(0);
  const locationBlocked = useLocationGate(state?.status === "TRACKING");
  const mapReady = useAfterTransition();
  const vm = useMemo(() => (state ? buildLiveRouteViewModel(state, config, nowMonotonicMs, plan) : null), [state, config, nowMonotonicMs, plan]);
  const summary = useMemo(() => (state ? buildEndRouteSummary(state) : null), [state]);

  // A new target (or sheet mode) starts collapsed so the map shows where to go.
  const sheetKey = vm ? `${vm.sheetMode}:${vm.activeStop?.stopId ?? ""}` : "";
  const [shownSheetKey, setShownSheetKey] = useState(sheetKey);
  if (sheetKey !== shownSheetKey) {
    setShownSheetKey(sheetKey);
    setSheetExpanded(false);
  }

  // Location revoked mid-route: no sheet may stay usable above the blocking modal.
  if (locationBlocked && overlay !== null) setOverlay(null);

  useTrackerEvents((events, latest) => {
    for (const feedback of deriveTrackerFeedback(events, latest)) {
      if (feedback.kind === "ARRIVED") {
        toast.show(feedback.message, "info");
      } else {
        setRedAlert(feedback.entityNames);
        toast.show(feedback.message, "danger");
      }
    }
  });

  const goHome = () => (router.canGoBack() ? router.back() : router.replace("/(mr)"));
  const close = () => setOverlay(null);
  const closeWithMessage = (message: string | null) => {
    setOverlay(null);
    if (message) toast.show(message, "info");
  };
  const go = useCallback(
    async (stopId: string, label: string) => {
      try {
        await trackerRuntime.selectActiveStop(stopId);
        setOverlay(null);
        setSheetExpanded(false);
        toast.show(headingToCopy(label), "info");
      } catch (err) {
        toast.show(err instanceof TrackerInputError ? err.message : "Couldn't switch stops. Try again.", "danger");
      }
    },
    [toast],
  );
  const collapseSheet = useCallback(() => setSheetExpanded(false), []);

  if (!hydrated || !state || !vm || !summary) {
    return (
      <SafeAreaView style={styles.safe} edges={["top", "left", "right", "bottom"]}>
        <View style={styles.center}>
          {hydrated ? (
            <>
              <Ionicons name="map-outline" size={44} color={colors.textMuted} />
              <Text style={styles.emptyTitle}>No active route</Text>
              <Text style={styles.emptyBody}>Start today&apos;s route from Home to begin tracking.</Text>
              <Button label="Back to Home" variant="field" onPress={goHome} />
            </>
          ) : (
            <>
              <ActivityIndicator color={colors.field.primary} />
              <Text style={styles.emptyBody}>Loading your route…</Text>
            </>
          )}
        </View>
      </SafeAreaView>
    );
  }

  const ended = vm.sheetMode === "ENDED";
  const active = vm.activeStop;
  return (
    <View style={styles.safe}>
      <LiveRouteMap
        ready={mapReady}
        pins={vm.pins}
        focus={vm.focus}
        userFix={vm.userFix}
        activeStopId={active?.stopId ?? null}
        topInset={topInset}
        bottomInset={sheetHeight}
        onGo={go}
        onPinSelected={collapseSheet}
      />

      <View
        style={[styles.top, { paddingTop: insets.top + spacing.xs, paddingLeft: insets.left, paddingRight: insets.right }]}
        pointerEvents="box-none"
        onLayout={(event) => setTopInset(Math.round(event.nativeEvent.layout.height))}
      >
        <LiveRouteHeader
          statusPill={vm.statusPill}
          gps={vm.gps}
          jointVisitDay={vm.jointVisitDay}
          showEndRoute={!ended}
          onBack={goHome}
          onEndRoute={() => setOverlay({ kind: "END" })}
        />
        {redAlert ? (
          <Pressable style={styles.alert} accessibilityRole="button" accessibilityHint="Dismisses the alert" onPress={() => setRedAlert(null)}>
            <Banner tone="danger" title="Visit auto-diverted" message={`${redAlert.join(", ")}: you left the location before submitting. Tap to dismiss.`} />
          </Pressable>
        ) : null}
      </View>

      <ActiveStopSheet
        vm={vm}
        summary={summary}
        expanded={sheetExpanded}
        onExpandedChange={setSheetExpanded}
        onCollapsedHeightChange={setSheetHeight}
        onVisitComplete={() => setOverlay({ kind: "HUB" })}
        onDivert={() => active && setOverlay({ kind: "DIVERT", stopId: active.stopId, label: active.title })}
        onOpenStops={() => setOverlay({ kind: "STOPS" })}
        onAddStop={() => setOverlay({ kind: "AD_HOC" })}
        onEndRoute={() => setOverlay({ kind: "END" })}
        onGo={go}
        onHome={goHome}
      />

      <LiveRouteOverlays
        overlay={overlay}
        state={state}
        config={config}
        nowMonotonicMs={nowMonotonicMs}
        plan={plan}
        vm={vm}
        onOpen={setOverlay}
        onClose={close}
        onCloseWithMessage={closeWithMessage}
        onEndedRoute={() => {
          setOverlay(null);
          router.replace("/(mr)");
        }}
        onGo={go}
      />
      <LocationRequiredModal visible={locationBlocked} onCancel={goHome} />
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  top: { position: "absolute", top: 0, left: 0, right: 0, gap: spacing.xs, paddingBottom: spacing.xs },
  alert: { paddingHorizontal: spacing.sm },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.lg, gap: spacing.sm },
  emptyTitle: { ...typography.heading, color: colors.text },
  emptyBody: { ...typography.body, color: colors.textMuted, textAlign: "center" },
});
