import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../../components/button";
import { Badge, ProgressBar } from "../../components/home-ui";
import { StopRow } from "../../components/stop-row";
import { LocationRequiredModal } from "../../features/tracker/components/location-required-modal";
import { navigationButtonLabel, resolveRouteEntry } from "../../features/tracker/route-lifecycle";
import { useStartNavigation } from "../../features/tracker/use-start-navigation";
import { useTodayRoutePlan } from "../../features/tracker/use-today-route-plan";
import { useTrackerView } from "../../features/tracker/use-tracker-snapshot";
import { routeTrackingStatus } from "../../features/tracker/view-models";
import { routeStatusLabel, stopProgressLabel, type RouteStatus } from "../../home/mr-home-state";
import { useMrHome } from "../../home/use-mr-home";
import { colors, spacing, touchTarget, typography } from "../../theme/tokens";
import { formatIstDateLabel, formatIstTime, getCurrentIstDateString } from "../../utils/ist-date";

/** Today's Stop List Preview, read from the offline bundle, with Start Navigation pinned in the thumb zone. */
export default function RoutePreview() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { home, prefetch } = useMrHome();
  const plan = useTodayRoutePlan();
  const tracker = useTrackerView();
  const todayIst = getCurrentIstDateString();
  const trackingStatus = routeTrackingStatus(tracker.state, plan?.id ?? null, todayIst);
  const navigation = useStartNavigation(plan);
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/(mr)"));
  const routeDate = home.kind === "ROUTE" ? home.istDate : (plan?.plan_date ?? null);
  const entry = resolveRouteEntry(
    home.kind === "ROUTE" ? home.status : null,
    trackingStatus,
    routeDate ? { routeDate, todayIst } : undefined,
  );
  const summaryMode = entry === "SUMMARY";
  const shownStatus: RouteStatus = entry === "SUMMARY" ? "COMPLETED" : entry === "RESUME" ? "IN_PROGRESS" : "PLANNED";
  const canNavigate = home.kind === "ROUTE" && !summaryMode && plan !== null && tracker.hydrated;
  const fetchedAt = prefetch.result?.fetchedAt ?? null;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleRow = (rowId: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  };
  const routeLabel = routeStatusLabel(shownStatus);
  const progressLabel = home.kind === "ROUTE" ? stopProgressLabel(home.completedStops, home.totalStops, home.divertedStops) : "";

  return (
    <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
      <View style={styles.titleBar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={goBack} style={styles.backButton}>
          <Ionicons name="arrow-back" size={24} color={colors.text} />
        </Pressable>
        <Text style={styles.title} accessibilityRole="header">
          {summaryMode ? "Today's Summary" : "Today's Stop List"}
        </Text>
      </View>

      {home.kind !== "ROUTE" ? (
        <View style={styles.empty}>
          <Ionicons name="calendar-clear-outline" size={44} color={colors.textMuted} />
          <Text style={styles.emptyTitle}>No stops to show</Text>
          <Text style={styles.emptyBody}>There is no route in today&apos;s offline bundle. Go back to Home and refresh.</Text>
          <Button label="Back to Home" variant="secondary" onPress={goBack} />
        </View>
      ) : (
        <FlatList
          data={home.stops}
          extraData={expanded}
          keyExtractor={(stop) => stop.rowId}
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            <View style={styles.header}>
              <View style={styles.summary}>
                <View style={styles.summaryText}>
                  <Text style={styles.routeTitle} numberOfLines={2}>
                    {home.areaLabel ?? "Today's Route"}
                  </Text>
                  <Text style={styles.routeDate}>{formatIstDateLabel(home.istDate)}</Text>
                </View>
                <Badge
                  label={routeLabel}
                  tone={routeLabel === "COMPLETED" ? "success" : routeLabel === "ACTIVE" ? "warning" : "info"}
                />
              </View>
              <ProgressBar progress={home.progress} label={progressLabel} />
              <Text style={styles.progressText}>{progressLabel}</Text>
              <View style={styles.chips}>
                <Badge label={`Doctors (${home.doctorCount})`} tone="brand" icon="medkit-outline" />
                <Badge label={`Chemists (${home.chemistCount})`} tone="info" icon="storefront-outline" />
                <Badge label={`Linked Chemists (${home.linkedChemistCount})`} tone="slate" icon="link-outline" />
              </View>
              {fetchedAt ? <Text style={styles.note}>Offline bundle downloaded at {formatIstTime(fetchedAt)}</Text> : null}
            </View>
          }
          renderItem={({ item }) => (
            <StopRow stop={item} expanded={expanded.has(item.rowId)} onToggle={item.linkedChemists.length > 0 ? () => toggleRow(item.rowId) : undefined} />
          )}
          ItemSeparatorComponent={() => <View style={styles.separator} />}
        />
      )}

      {canNavigate ? (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
          <Button
            label={navigationButtonLabel(entry)}
            leadingIcon="navigate"
            loading={navigation.starting}
            onPress={navigation.start}
          />
        </View>
      ) : null}
      <LocationRequiredModal visible={navigation.locationRequired} onCancel={navigation.dismissLocationRequired} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  titleBar: { flexDirection: "row", alignItems: "center", gap: spacing.xs, paddingHorizontal: spacing.md, minHeight: touchTarget.min + spacing.xs, backgroundColor: colors.background },
  backButton: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginLeft: -spacing.xs },
  title: { ...typography.title, color: colors.text, flex: 1 },
  list: { padding: spacing.screen, paddingBottom: spacing.xxl + spacing.xl },
  header: { gap: spacing.sm, marginBottom: spacing.md },
  summary: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: spacing.xs },
  summaryText: { flex: 1, minWidth: 0 },
  routeTitle: { ...typography.heading, color: colors.text },
  routeDate: { ...typography.label, color: colors.textMuted },
  progressText: { ...typography.bodyStrong, color: colors.text },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  note: { ...typography.caption, color: colors.textMuted },
  separator: { height: spacing.xs },
  footer: { paddingHorizontal: spacing.screen, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.background },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.lg, gap: spacing.sm },
  emptyTitle: { ...typography.heading, color: colors.text },
  emptyBody: { ...typography.body, color: colors.textMuted, textAlign: "center" },
});
