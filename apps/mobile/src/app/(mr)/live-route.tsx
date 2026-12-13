import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { useToast } from "../../components/toast";
import { ActiveStopCard } from "../../features/tracker/components/active-stop-card";
import { EndRouteModal } from "../../features/tracker/components/end-route-modal";
import { FormalDivertSheet } from "../../features/tracker/components/formal-divert-sheet";
import { LiveRouteStatusStrip, LiveRouteTopBar } from "../../features/tracker/components/live-route-header";
import { LiveRouteMap } from "../../features/tracker/components/live-route-map";
import { LocationRequiredModal } from "../../features/tracker/components/location-required-modal";
import { ModalHubSheet } from "../../features/tracker/components/modal-hub-sheet";
import { AllStopsDoneCard, RouteEndedCard } from "../../features/tracker/components/route-ended-card";
import { StopsOverviewSheet } from "../../features/tracker/components/stops-overview-sheet";
import { useLocationGate } from "../../features/tracker/use-location-gate";
import { useTodayRoutePlan } from "../../features/tracker/use-today-route-plan";
import { useTrackerEvents, useTrackerView } from "../../features/tracker/use-tracker-snapshot";
import { buildEndRouteSummary, buildLiveRouteViewModel, buildStopAdvanceMessage, deriveTrackerFeedback } from "../../features/tracker/view-models";
import { trackerRuntime } from "../../services/runtime";
import { colors, spacing, typography } from "../../theme/tokens";

type Overlay = { kind: "HUB" } | { kind: "DIVERT"; stopId: string; stopNumber: number } | { kind: "STOPS" } | { kind: "END" };

/** Live Route: map, the armed stop and its actions. Every rule runs in trackerRuntime; this screen only renders it. */
export default function LiveRoute() {
  const router = useRouter();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const { state, config, nowMonotonicMs, hydrated } = useTrackerView();
  const plan = useTodayRoutePlan();
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [redAlert, setRedAlert] = useState<string[] | null>(null);
  const locationBlocked = useLocationGate(state?.status === "TRACKING");
  const vm = useMemo(() => (state ? buildLiveRouteViewModel(state, config, nowMonotonicMs, plan) : null), [state, config, nowMonotonicMs, plan]);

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

  if (!hydrated || !state || !vm) {
    return (
      <SafeAreaView style={styles.safe} edges={["top", "left", "right", "bottom"]}>
        <View style={styles.center}>
          {hydrated ? (
            <>
              <Ionicons name="map-outline" size={44} color={colors.textMuted} />
              <Text style={styles.emptyTitle}>No active route</Text>
              <Text style={styles.emptyBody}>Start today&apos;s route from Home to begin tracking.</Text>
              <Button label="Back to Home" variant="secondary" onPress={goHome} />
            </>
          ) : (
            <>
              <ActivityIndicator color={colors.goldText} />
              <Text style={styles.emptyBody}>Loading your route…</Text>
            </>
          )}
        </View>
      </SafeAreaView>
    );
  }

  const active = vm.activeStop;
  return (
    <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
      <View style={styles.header}>
        <LiveRouteTopBar progressLabel={vm.progressLabel} showEndRoute={vm.phase !== "ENDED"} onBack={goHome} onEndRoute={() => setOverlay({ kind: "END" })} />
        <LiveRouteStatusStrip statusPill={vm.statusPill} gps={vm.gps} jointVisitDay={vm.jointVisitDay} />
      </View>

      <View style={styles.map}>
        <LiveRouteMap pins={vm.pins} focus={vm.focus} userFix={vm.userFix} activeStopId={active?.stopId ?? null} onOpenStops={() => setOverlay({ kind: "STOPS" })} />
      </View>

      <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
        {redAlert ? (
          <Pressable accessibilityRole="button" accessibilityHint="Dismisses the alert" onPress={() => setRedAlert(null)}>
            <Banner tone="danger" title="Visit auto-diverted" message={`${redAlert.join(", ")}: you left the location before submitting. Tap to dismiss.`} />
          </Pressable>
        ) : null}
        {vm.phase === "ENDED" ? (
          <RouteEndedCard counts={buildEndRouteSummary(state)} onHome={goHome} />
        ) : vm.phase === "ALL_STOPS_DONE" || !active ? (
          <AllStopsDoneCard onEndRoute={() => setOverlay({ kind: "END" })} />
        ) : (
          <ActiveStopCard
            stop={active}
            visitCompleteEnabled={vm.visitCompleteEnabled}
            visitCompleteLabel={vm.visitCompleteLabel}
            divertEnabled={vm.divertEnabled}
            onVisitComplete={() => setOverlay({ kind: "HUB" })}
            onDivert={() => setOverlay({ kind: "DIVERT", stopId: active.stopId, stopNumber: active.number })}
          />
        )}
      </View>

      {overlay?.kind === "HUB" ? (
        <ModalHubSheet state={state} config={config} nowMonotonicMs={nowMonotonicMs} plan={plan} onClose={close} onStopFinished={closeWithMessage} />
      ) : null}
      {overlay?.kind === "DIVERT" ? (
        <FormalDivertSheet
          stopNumber={overlay.stopNumber}
          onSubmit={(reason) => trackerRuntime.divertStop(reason)}
          onClose={close}
          onDiverted={() => closeWithMessage(buildStopAdvanceMessage(trackerRuntime.getSnapshot().state, overlay.stopId))}
        />
      ) : null}
      {overlay?.kind === "STOPS" ? <StopsOverviewSheet stops={vm.stops} onClose={close} /> : null}
      {overlay?.kind === "END" ? (
        <EndRouteModal counts={buildEndRouteSummary(state)} onCancel={close} onConfirm={(eodNote) => trackerRuntime.endRoute(eodNote)} onEnded={close} />
      ) : null}
      <LocationRequiredModal visible={locationBlocked} onCancel={goHome} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { gap: spacing.xs, paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  map: { flex: 1 },
  bottom: { gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm, backgroundColor: colors.background },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.lg, gap: spacing.sm },
  emptyTitle: { ...typography.heading, color: colors.text },
  emptyBody: { ...typography.body, color: colors.textMuted, textAlign: "center" },
});
