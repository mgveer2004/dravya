import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { Badge, ProgressBar } from "../../components/home-ui";
import { StopRow } from "../../components/stop-row";
import { useMrHome } from "../../home/use-mr-home";
import { colors, spacing, touchTarget, typography } from "../../theme/tokens";
import { formatIstDateLabel, formatIstTime } from "../../utils/ist-date";

/** Today's Stop List Preview, read from the offline bundle. Live map, geofencing and visit forms arrive in Steps 4.5–4.7. */
export default function RoutePreview() {
  const router = useRouter();
  const { home, prefetch } = useMrHome();
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/(mr)"));
  const summaryMode = home.kind === "ROUTE" && home.status === "COMPLETED";
  const fetchedAt = prefetch.result?.fetchedAt ?? null;

  return (
    <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
      <View style={styles.titleBar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={goBack} style={styles.backButton}>
          <Ionicons name="arrow-back" size={26} color={colors.brand} />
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
          keyExtractor={(stop) => stop.stopId}
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            <View style={styles.header}>
              <Banner tone="info" message="Live GPS Map, Geofencing & Visit Submission unlock in Steps 4.5–4.7" />
              <View style={styles.summary}>
                <View style={styles.summaryText}>
                  <Text style={styles.routeTitle} numberOfLines={2}>
                    {home.areaLabel ?? "Today's Route"}
                  </Text>
                  <Text style={styles.routeDate}>{formatIstDateLabel(home.istDate)}</Text>
                </View>
                <Badge
                  label={home.status === "IN_PROGRESS" ? "IN PROGRESS" : home.status}
                  tone={home.status === "COMPLETED" ? "success" : home.status === "IN_PROGRESS" ? "warning" : "info"}
                />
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
              {fetchedAt ? <Text style={styles.note}>Offline bundle downloaded at {formatIstTime(fetchedAt)}</Text> : null}
            </View>
          }
          renderItem={({ item }) => <StopRow stop={item} />}
          ItemSeparatorComponent={() => <View style={styles.separator} />}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  titleBar: { flexDirection: "row", alignItems: "center", gap: spacing.xs, paddingHorizontal: spacing.md, minHeight: touchTarget.min + spacing.xs, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border },
  backButton: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginLeft: -spacing.xs },
  title: { ...typography.title, color: colors.text, flex: 1 },
  list: { padding: spacing.md, paddingBottom: spacing.xl },
  header: { gap: spacing.sm, marginBottom: spacing.md },
  summary: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: spacing.xs },
  summaryText: { flex: 1, minWidth: 0 },
  routeTitle: { ...typography.heading, color: colors.text },
  routeDate: { ...typography.label, color: colors.textMuted },
  progressText: { ...typography.bodyStrong, color: colors.text },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  note: { ...typography.caption, color: colors.textMuted },
  separator: { height: spacing.xs },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.lg, gap: spacing.sm },
  emptyTitle: { ...typography.heading, color: colors.text },
  emptyBody: { ...typography.body, color: colors.textMuted, textAlign: "center" },
});
