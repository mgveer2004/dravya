import { useMemo, useRef, useState } from "react";
import { Alert, Linking, RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GoldenHeaderBand } from "../../../components/golden-header-band";
import { StatusBarScrim } from "../../../components/status-bar-scrim";
import { useToast } from "../../../components/toast";
import { resolveAreaPills } from "../../../features/home/area-pills";
import { GreetingRow } from "../../../features/home/greeting-row";
import { HeroCard } from "../../../features/home/hero-card";
import { resolveHeroModel } from "../../../features/home/hero-model";
import { HomeTopBar } from "../../../features/home/home-top-bar";
import { isJointVisitDay, jointVisitBannerText } from "../../../features/home/joint-visit";
import { JointVisitBanner } from "../../../features/home/joint-visit-banner";
import { MetricCards } from "../../../features/home/metric-cards";
import { resolvePlannerSubtitle } from "../../../features/home/planner-subtitle";
import { useTodayReminderTitle } from "../../../features/planner/use-today-reminder";
import { QuickActions } from "../../../features/home/quick-actions";
import { resolveTodayMetrics } from "../../../features/home/today-metrics";
import { LocationRequiredModal } from "../../../features/tracker/components/location-required-modal";
import { useStartNavigation } from "../../../features/tracker/use-start-navigation";
import { useTrackerView } from "../../../features/tracker/use-tracker-snapshot";
import { routeTrackingStatus } from "../../../features/tracker/view-models";
import { UpcomingButton } from "../../../features/home/upcoming-button";
import { useHeaderSync } from "../../../features/home/use-header-sync";
import { useRefreshNow } from "../../../features/home/use-refresh-now";
import { useGuardedNavigate } from "../../../hooks/use-guarded-navigate";
import { firstName } from "../../../home/territory-label";
import { mergeMonthVisits } from "../../../home/live-progress";
import { resolveMrKpi, type RouteStatus } from "../../../home/mr-home-state";
import { useMrKpi, useUnreadCount } from "../../../home/use-home-data";
import { useMrHome } from "../../../home/use-mr-home";
import { ensureAlwaysOnLocation, getAlwaysOnLocationBlocker, type AlwaysOnLocationBlocker } from "../../../permissions/location-guard";
import { useSession } from "../../../session/session-context";
import { colors, getScreenPadding, spacing } from "../../../theme/tokens";
import { getCurrentIstDateString, getIstGreeting } from "../../../utils/ist-date";

const BLOCKER_COPY: Record<AlwaysOnLocationBlocker, string> = {
  SERVICES_DISABLED: "Location Services are turned off. Turn them on in your phone settings so Dravya can verify your visits.",
  FOREGROUND_DENIED: "Dravya needs location access to run your route.",
  FOREGROUND_BLOCKED: "Location access is blocked. Open Settings and allow location for Dravya.",
  BACKGROUND_DENIED: "Choose \"Allow all the time\" (Android) or \"Always\" (iOS) so your route keeps working with the screen off.",
  BACKGROUND_BLOCKED: "Location is not set to \"Allow all the time\". Open Settings, then Location, and choose \"Allow all the time\" for Dravya.",
};

export default function MrHome() {
  const open = useGuardedNavigate();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { state } = useSession();
  const { home, prefetch, routePayload, localMetToday } = useMrHome();
  const sync = useHeaderSync();
  const isOnline = sync.isOnline;
  const kpi = useMrKpi();
  const unread = useUnreadCount();
  const { refreshNow, refreshing } = useRefreshNow();
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [starting, setStarting] = useState(false);
  const heroInFlightRef = useRef<boolean>(false);
  const gutter = getScreenPadding(width);
  const todayIst = getCurrentIstDateString();
  const todayReminder = useTodayReminderTitle();
  const payload = prefetch.result?.payload ?? null;
  const pending = state.pendingOutboxCount;

  const areas = useMemo(() => resolveAreaPills((state.bootstrap?.territory.areas ?? []).map((a) => ({ code: a.code, name: a.name }))), [state.bootstrap]);
  const tracker = useTrackerView();
  const trackingStatus = routeTrackingStatus(tracker.state, home.kind === "ROUTE" ? home.planId : null, todayIst);
  const livePlan = useMemo(() => {
    if (home.kind !== "ROUTE") return null;
    return routePayload?.route_plans.find((item) => item.id === home.planId) ?? null;
  }, [home, routePayload]);
  const navigation = useStartNavigation(livePlan, "push");
  const hero = resolveHeroModel({
    home,
    // Until the tracker's SQLite read lands, an open route could flash "Start Today's Route".
    hydrating: (prefetch.result === null && !prefetch.error) || !tracker.hydrated,
    isOnline,
    prefetchStatus: prefetch.result?.status ?? null,
    trackingStatus,
    todayIst,
  });
  const metrics = resolveTodayMetrics(routePayload, todayIst);
  const kpiView = resolveMrKpi(kpi.loaded?.data ?? null, todayIst);
  const monthVisits = mergeMonthVisits(kpiView.mtdVisits, kpiView.todayDone, localMetToday);
  const jointVisit = isJointVisitDay(payload, todayIst);

  const onPullRefresh = async () => {
    setPullRefreshing(true);
    try {
      await refreshNow({ isOnline, pending });
    } finally {
      setPullRefreshing(false);
    }
  };

  const download = async () => {
    setDownloading(true);
    try {
      const result = await prefetch.refresh();
      if (!result?.payload) toast.show("No connection. Connect to the internet to download today's route.", "warning");
      else toast.show("Today's route is ready offline.", "info");
    } catch {
      toast.show("Couldn't download today's route. Try again in a moment.", "warning");
    } finally {
      setDownloading(false);
    }
  };

  const openPreview = () => open("/(mr)/route-preview");

  const onHeroPress = async (status: RouteStatus) => {
    if (status === "COMPLETED") return openPreview();
    if (status === "IN_PROGRESS") {
      // The session is already on this phone: the map can open immediately. After Sign Out the bundle can
      // still say in progress while SQLite is empty — that path must create the session before navigating.
      if (trackingStatus === "OPEN" && tracker.state?.status === "TRACKING") {
        open("/(mr)/live-route");
        return;
      }
      navigation.start();
      return;
    }
    // Checked before any state update or await: two taps in the same frame both see `starting === false`.
    if (heroInFlightRef.current) return;
    heroInFlightRef.current = true;
    setStarting(true);
    try {
      if (status === "PLANNED") {
        const location = await ensureAlwaysOnLocation();
        const blocker = getAlwaysOnLocationBlocker(location);
        if (blocker) {
          Alert.alert("Location needed to start your route", BLOCKER_COPY[blocker], [
            { text: "Not Now", style: "cancel" },
            { text: "Open Settings", onPress: () => void Linking.openSettings() },
          ]);
          return;
        }
      }
      if (!payload) {
        const result = await prefetch.refresh();
        if (!result?.payload) {
          Alert.alert("Route not downloaded", "Internet connection required once at shift start to download today's route and visit questions.");
          return;
        }
      }
      openPreview();
    } catch {
      toast.show("Couldn't start the route. Try again.", "warning");
    } finally {
      heroInFlightRef.current = false;
      setStarting(false);
    }
  };

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.safe}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={pullRefreshing}
            onRefresh={() => void onPullRefresh()}
            colors={[colors.goldText]}
            tintColor={colors.goldText}
            progressViewOffset={insets.top}
          />
        }
    >
        <View style={[styles.top, { paddingTop: insets.top + spacing.xxs, paddingHorizontal: gutter }]}>
          {/* Luminous champagne glow: from the top edge down ~72% of the viewport, dissolving into the porcelain canvas. */}
          <GoldenHeaderBand />

          <HomeTopBar sync={sync} unread={unread} refreshing={refreshing} onRefreshNow={() => refreshNow({ isOnline, pending })} />

          <GreetingRow greeting={getIstGreeting()} name={firstName(state.authUser?.full_name)} areas={areas} />

          {jointVisit ? <JointVisitBanner text={jointVisitBannerText(null)} /> : null}

        <View style={styles.heroGroup}>
          <HeroCard
            model={hero}
            starting={starting || navigation.starting}
            downloading={downloading}
            onPress={() => (hero.kind === "ACTIVE" ? void onHeroPress(hero.status) : undefined)}
            onDownload={() => void download()}
          />
          {home.kind !== "BENCHED" ? <UpcomingButton onPress={() => open("/(mr)/schedule")} /> : null}
        </View>

        <MetricCards metrics={metrics} monthVisits={monthVisits} />
        </View>

        <QuickActions
          planner={resolvePlannerSubtitle(todayReminder)}
          eodPending={home.kind === "ROUTE" && home.status !== "COMPLETED"}
          onActivityLogs={() => open("/(mr)/activity-logs")}
          onPlanner={() => open("/(mr)/planner")}
          onPerformance={() => open("/(mr)/performance")}
          onEodReports={() => open("/(mr)/eod-reports")}
        />
      </ScrollView>
      <StatusBarScrim />
      <LocationRequiredModal visible={navigation.locationRequired} onCancel={navigation.dismissLocationRequired} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.porcelain },
  safe: { flex: 1 },
  /** Lets the Quick Actions sheet stretch to the bottom of short screens. */
  content: { flexGrow: 1 },
  top: { gap: spacing.md },
  /** 16 (stack gap) + 4 = 20 of clean breathing room under `Rooted in Knowledge.`. */
  heroGroup: { gap: spacing.sm, marginTop: spacing.xxs },
});
