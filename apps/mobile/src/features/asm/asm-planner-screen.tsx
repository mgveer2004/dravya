import { ActivityIndicator, StyleSheet, Text } from "react-native";
import { Banner } from "../../components/banner";
import { PageScreen } from "../../components/page-screen";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { colors, spacing, typography } from "../../theme/tokens";
import { AsmHomeSection } from "./asm-home-section";
import { PlannerRow } from "./asm-upcoming";
import { useAsmHomeView } from "./use-asm-home-view";

/** The ASM's own upcoming My Planner entries (GET /api/my-planner, next 30 days), read-only. */
export function AsmPlannerScreen() {
  const home = useAsmHomeView();
  const pull = useUserRefresh(home.refetch);
  const view = home.view;
  const events = view?.upcoming ?? null;

  return (
    <PageScreen title="My Planner" subtitle="Your schedule for the next 30 days" showBack backFallback="/(asm)/(tabs)" refreshing={pull.refreshing} onRefresh={() => void pull.refresh()}>
      {home.loaded?.fromCache ? <Banner tone="info" message="Offline. Showing your schedule saved earlier. Pull down to refresh." /> : null}
      {!view ? (
        home.error ? (
          <Banner tone="warning" title="Couldn't load your planner" message="Pull down to try again." />
        ) : (
          <ActivityIndicator style={styles.spinner} size="large" color={colors.goldText} />
        )
      ) : events === null ? (
        <Banner tone="warning" title="Couldn't load your planner" message="Pull down to try again." />
      ) : (
        <AsmHomeSection title={`Upcoming (${events.length}${view.upcomingHasMore ? "+" : ""})`}>
          {events.length === 0 ? <Text style={styles.empty}>Nothing scheduled in the next 30 days.</Text> : null}
          {events.map((event, index) => (
            <PlannerRow key={event.id} event={event} divider={index > 0} />
          ))}
          {view.upcomingHasMore ? <Text style={styles.note}>Showing your next {events.length} entries.</Text> : null}
        </AsmHomeSection>
      )}
    </PageScreen>
  );
}

const styles = StyleSheet.create({
  spinner: { marginVertical: spacing.xl },
  empty: { ...typography.body, color: colors.textMuted },
  note: { ...typography.caption, color: colors.textMuted },
});
