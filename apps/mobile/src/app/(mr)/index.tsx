import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { ActivityIndicator, Alert, Linking, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { HomeHeader } from "../../components/home-header";
import { ActionTile, Badge, Card, Grid, ProgressBar, SectionTitle, StatCard } from "../../components/home-ui";
import { StopRow } from "../../components/stop-row";
import { useToast } from "../../components/toast";
import { formatRate, formatRatio } from "../../home/kpi";
import { resolveMrKpi, type MrHomeState, type RouteStatus } from "../../home/mr-home-state";
import { useMrKpi, useNotificationsSnapshot, useTerritory, useUnreadCount } from "../../home/use-home-data";
import { useMrHome } from "../../home/use-mr-home";
import { getAlwaysOnLocationBlocker, ensureAlwaysOnLocation, type AlwaysOnLocationBlocker } from "../../permissions/location-guard";
import { useSession } from "../../session/session-context";
import { colors, radii, spacing, typography } from "../../theme/tokens";
import { formatIstDateLabel, getCurrentIstDateString } from "../../utils/ist-date";

const STATUS_BADGE: Record<RouteStatus, { label: string; tone: "info" | "warning" | "success" }> = {
  PLANNED: { label: "PLANNED", tone: "info" },
  IN_PROGRESS: { label: "IN PROGRESS", tone: "warning" },
  COMPLETED: { label: "COMPLETED", tone: "success" },
};

const PRIMARY_LABEL: Record<RouteStatus, string> = {
  PLANNED: "Start Route",
  IN_PROGRESS: "Resume Active Route",
  COMPLETED: "View Today's Summary",
};

const BLOCKER_COPY: Record<AlwaysOnLocationBlocker, string> = {
  SERVICES_DISABLED: "Location Services are turned off. Turn them on in your phone settings so Dravya can verify your visits.",
  FOREGROUND_DENIED: "Dravya needs location access to run your route.",
  FOREGROUND_BLOCKED: "Location access is blocked. Open Settings and allow location for Dravya.",
  BACKGROUND_DENIED: "Choose \"Allow all the time\" (Android) or \"Always\" (iOS) so your route keeps working with the screen off.",
  BACKGROUND_BLOCKED: "Location is not set to \"Allow all the time\". Open Settings, then Location, and choose \"Allow all the time\" for Dravya.",
};

export default function MrHome() {
  const router = useRouter();
  const toast = useToast();
  const { actions } = useSession();
  const { home, strip, isBenched, prefetch } = useMrHome();
  const kpi = useMrKpi();
  const territory = useTerritory();
  const notifications = useNotificationsSnapshot();
  const unread = useUnreadCount();
  const [refreshing, setRefreshing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [starting, setStarting] = useState(false);

  const kpiView = resolveMrKpi(kpi.loaded?.data ?? null, getCurrentIstDateString());

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const outcomes = await Promise.allSettled([actions.refreshBootstrap(), prefetch.refresh(), kpi.refetch(), notifications.refetch(), territory.refetch()]);
      if (outcomes[1].status === "rejected") toast.show("Couldn't refresh today's route. Try again in a moment.", "warning");
    } finally {
      setRefreshing(false);
    }
  }, [actions, prefetch, kpi, notifications, territory, toast]);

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

  const openPreview = () => router.push("/(mr)/route-preview");

  const onPrimary = async (status: RouteStatus) => {
    if (status === "COMPLETED") return openPreview();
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
      if (!prefetch.result?.payload) {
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
      setStarting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
      <HomeHeader role="MR" />
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} colors={[colors.brand]} tintColor={colors.brand} />}
      >
        {!isBenched ? (
          strip.kind === "CHECKING" ? (
            <Card style={styles.stripRow}>
              <ActivityIndicator color={colors.brand} />
              <Text style={styles.stripText}>Checking today&apos;s route…</Text>
            </Card>
          ) : strip.kind === "NOT_DOWNLOADED" ? (
            <Card tone="warning">
              <View style={styles.stripRow}>
                <Ionicons name="cloud-download-outline" size={24} color={colors.warning} />
                <Text style={[styles.stripText, { color: colors.warning }]}>{strip.message}</Text>
              </View>
              <Button label="Download Today's Route" onPress={() => void download()} loading={downloading} />
            </Card>
          ) : (
            <Card tone={strip.kind === "SYNCED" ? "success" : "info"}>
              <View style={styles.stripRow}>
                <Ionicons name={strip.kind === "SYNCED" ? "checkmark-circle" : "cloud-offline-outline"} size={24} color={strip.kind === "SYNCED" ? colors.success : colors.info} />
                <Text style={[styles.stripText, { color: strip.kind === "SYNCED" ? colors.success : colors.info }]}>{strip.message}</Text>
                {strip.kind === "SYNCED" ? (
                  <View style={styles.refreshBtn}>
                    <Button label="Refresh" variant="secondary" onPress={() => void download()} loading={downloading} />
                  </View>
                ) : null}
              </View>
            </Card>
          )
        ) : null}

        <HeroCard
          home={home}
          starting={starting}
          onPrimary={(status) => void onPrimary(status)}
          onOpenPlanner={() => router.push("/(mr)/planner")}
        />

        <View style={styles.section}>
          <SectionTitle>Your numbers</SectionTitle>
          <View style={styles.kpiRow}>
            <StatCard label="Today" value={formatRatio(kpiView.todayDone, kpiView.todayPlanned)} caption="stops done" />
            <StatCard label="MTD Visits" value={kpiView.mtdVisits === null ? "—" : String(kpiView.mtdVisits)} caption="this month" />
            <StatCard label="Met Rate" value={formatRate(kpiView.metRate)} caption="of visits" />
          </View>
          {kpi.loaded?.fromCache ? <Text style={styles.note}>Showing numbers saved earlier. Pull down to refresh.</Text> : null}
          {kpi.error && !kpi.loaded ? <Banner tone="info" message="Numbers will appear once you're online." /> : null}
        </View>

        <View style={styles.section}>
          <SectionTitle>Quick actions</SectionTitle>
          <Grid>
            {!isBenched ? <ActionTile label="Add Doctor" icon="medkit-outline" onPress={() => router.push("/(mr)/add-doctor")} /> : null}
            {!isBenched ? <ActionTile label="Add Chemist" icon="storefront-outline" onPress={() => router.push("/(mr)/add-chemist")} /> : null}
            <ActionTile label="Doctors & Chemists" icon="people-outline" onPress={() => router.push("/(mr)/directory")} />
            <ActionTile label="My Planner" icon="calendar-outline" onPress={() => router.push("/(mr)/planner")} />
          </Grid>
          {unread > 0 ? (
            <Button label={`${unread} unread alert${unread === 1 ? "" : "s"}`} variant="link" onPress={() => router.push("/(mr)/notifications")} />
          ) : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function HeroCard({
  home,
  starting,
  onPrimary,
  onOpenPlanner,
}: {
  home: MrHomeState;
  starting: boolean;
  onPrimary: (status: RouteStatus) => void;
  onOpenPlanner: () => void;
}) {
  if (home.kind === "BENCHED") {
    return (
      <Card style={styles.hero}>
        <View style={styles.heroIcon}>
          <Ionicons name="map-outline" size={32} color={colors.textMuted} />
        </View>
        <Text style={styles.heroTitle} accessibilityRole="header">
          No Territory Assigned Yet
        </Text>
        <Text style={styles.heroBody}>Contact your Area Sales Manager (ASM) to get mapped to an area before starting field routes.</Text>
      </Card>
    );
  }

  if (home.kind === "NO_ROUTE") {
    const copy =
      home.reason === "NOT_DOWNLOADED"
        ? { title: "Today's Route Not Downloaded", body: "Connect to the internet and tap Download Today's Route above to see your stops." }
        : home.reason === "OFF_DAY"
          ? { title: "No Field Route Today", body: `Today is planned as ${(home.dayType ?? "a non-field day").toLowerCase().replace(/_/g, " ")}. Enjoy the day, or check My Planner.` }
          : { title: "No Route Scheduled for Today", body: "Your ASM hasn't published a route for today. You can review upcoming days in My Planner." };
    return (
      <Card style={styles.hero}>
        <View style={styles.heroIcon}>
          <Ionicons name="calendar-clear-outline" size={32} color={colors.textMuted} />
        </View>
        <Text style={styles.heroTitle} accessibilityRole="header">
          {copy.title}
        </Text>
        <Text style={styles.heroBody}>{copy.body}</Text>
        <Button label="Open My Planner" variant="secondary" onPress={onOpenPlanner} />
      </Card>
    );
  }

  const badge = STATUS_BADGE[home.status];
  return (
    <Card style={styles.routeCard}>
      <View style={styles.routeHeader}>
        <View style={styles.routeHeaderText}>
          <Text style={styles.routeTitle} numberOfLines={2} accessibilityRole="header">
            {home.areaLabel ?? "Today's Route"}
          </Text>
          <Text style={styles.routeDate}>{formatIstDateLabel(home.istDate)}</Text>
        </View>
        <Badge label={badge.label} tone={badge.tone} />
      </View>

      <ProgressBar progress={home.progress} label={`${home.completedStops} of ${home.totalStops} stops completed`} />
      <Text style={styles.progressText}>
        {home.completedStops} of {home.totalStops} stops completed
      </Text>

      <View style={styles.chips}>
        <Badge label={`Doctors (${home.doctorCount})`} tone="brand" icon="medkit-outline" />
        <Badge label={`Chemists (${home.chemistCount})`} tone="info" icon="storefront-outline" />
        <Badge label={`Linked Chemists (${home.linkedChemistCount})`} tone="slate" icon="link-outline" />
      </View>

      <View style={styles.nextUp}>
        <Text style={styles.nextUpTitle}>{home.status === "COMPLETED" ? "Today's stops" : "Next up"}</Text>
        {home.nextUp.map((stop) => (
          <StopRow key={stop.stopId} stop={stop} />
        ))}
      </View>

      <Button label={PRIMARY_LABEL[home.status]} onPress={() => onPrimary(home.status)} loading={starting} />
    </Card>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl },
  stripRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  stripText: { ...typography.bodyStrong, color: colors.text, flex: 1 },
  refreshBtn: { width: 104 },
  hero: { alignItems: "center", paddingVertical: spacing.lg, gap: spacing.sm },
  heroIcon: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.surfaceMuted, alignItems: "center", justifyContent: "center" },
  heroTitle: { ...typography.heading, color: colors.text, textAlign: "center" },
  heroBody: { ...typography.body, color: colors.textMuted, textAlign: "center" },
  routeCard: { borderColor: colors.brand, borderWidth: 2, gap: spacing.sm },
  routeHeader: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: spacing.xs },
  routeHeaderText: { flex: 1, minWidth: 0 },
  routeTitle: { ...typography.title, color: colors.text },
  routeDate: { ...typography.label, color: colors.textMuted },
  progressText: { ...typography.bodyStrong, color: colors.text },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  nextUp: { gap: spacing.xs },
  nextUpTitle: { ...typography.label, color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.5 },
  section: { gap: spacing.sm },
  kpiRow: { flexDirection: "row", gap: spacing.xs },
  note: { ...typography.caption, color: colors.textMuted, borderRadius: radii.sm },
});
