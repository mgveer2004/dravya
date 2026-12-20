import { useMemo, useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner } from "../../../components/banner";
import { GoldenHeaderBand } from "../../../components/golden-header-band";
import { StatusBarScrim } from "../../../components/status-bar-scrim";
import { asmAreaSummary } from "../../../features/asm/asm-areas";
import { AsmFieldAlerts } from "../../../features/asm/asm-field-alerts";
import { AsmHomeHeader } from "../../../features/asm/asm-home-header";
import { AsmKpiGrid } from "../../../features/asm/asm-kpi-grid";
import { AsmMenuDrawer } from "../../../features/asm/asm-menu-drawer";
import { AsmMtdStrip } from "../../../features/asm/asm-mtd-strip";
import { AsmTeamToday } from "../../../features/asm/asm-team-today";
import { AsmUpcoming } from "../../../features/asm/asm-upcoming";
import { AsmUrgentStrip } from "../../../features/asm/asm-urgent-strip";
import { AsmVisitsSheet } from "../../../features/asm/asm-visits-sheet";
import { useAsmHomeView } from "../../../features/asm/use-asm-home-view";
import { firstName } from "../../../home/territory-label";
import { useNotificationsSnapshot, useUnreadCount } from "../../../home/use-home-data";
import { useGuardedNavigate } from "../../../hooks/use-guarded-navigate";
import { useUserRefresh } from "../../../hooks/use-user-refresh";
import { useSession } from "../../../session/session-context";
import { colors, getScreenPadding, spacing } from "../../../theme/tokens";
import { formatIstDateLabel, getCurrentIstDateString, getIstGreeting } from "../../../utils/ist-date";

/** ASM Home: team management and joint visits only. ASMs do not run solo routes, so there is no "own route" card. */
export default function AsmHome() {
  const open = useGuardedNavigate();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  const { state } = useSession();
  const home = useAsmHomeView();
  const notifications = useNotificationsSnapshot();
  const unread = useUnreadCount();
  const [menuOpen, setMenuOpen] = useState(false);
  const [visitsOpen, setVisitsOpen] = useState(false);
  const pull = useUserRefresh(() => Promise.allSettled([home.refetch(), notifications.refetch()]));

  const { view } = home;
  const fullName = state.authUser?.full_name ?? "";
  const areaSummary = asmAreaSummary(home.areas);
  const unreadItems = useMemo(() => (notifications.loaded?.data.items ?? []).filter((item) => item.read_at === null), [notifications.loaded]);
  const openApprovals = () => open("/(asm)/(tabs)/approvals");

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.flex}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + spacing.xxs, paddingHorizontal: gutter, paddingBottom: insets.bottom + 96 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={pull.refreshing} onRefresh={() => void pull.refresh()} colors={[colors.goldText]} tintColor={colors.goldText} progressViewOffset={insets.top} />
        }
      >
        <GoldenHeaderBand />

        <AsmHomeHeader
          greeting={getIstGreeting()}
          name={firstName(fullName)}
          areaSummary={areaSummary}
          dateLabel={formatIstDateLabel(getCurrentIstDateString())}
          unread={unread}
          onOpenMenu={() => setMenuOpen(true)}
        />

        {home.loaded?.fromCache ? <Banner tone="info" message="Offline. Showing your team's numbers saved earlier. Pull down to refresh." /> : null}

        {!view ? (
          home.error ? (
            <Banner tone="warning" title="Couldn't load your team" message="Pull down to try again. Team numbers need a connection the first time." />
          ) : (
            <ActivityIndicator style={styles.spinner} size="large" color={colors.goldText} />
          )
        ) : (
          <>
            <AsmUrgentStrip bellCards={view.bellCards} adHocPending={view.approvals.adHoc} onOpenApprovals={openApprovals} />
            <AsmKpiGrid
              view={view}
              onActiveMrs={() => open("/(asm)/(tabs)/team")}
              onVisits={() => setVisitsOpen(true)}
              onApprovals={openApprovals}
              onEod={() => open("/(asm)/eod-reports")}
            />
            <AsmMtdStrip mtd={view.kpi.mtd} />
            <AsmTeamToday team={view.team} stale={view.stale} truncated={view.teamTruncated} />
            <AsmFieldAlerts alerts={view.fieldAlerts} unreadNotifications={unreadItems} onViewAll={() => open("/(asm)/notifications")} />
            <AsmUpcoming events={view.upcoming} onOpenPlanner={() => open("/(asm)/planner")} />
            <AsmVisitsSheet visible={visitsOpen} view={view} onClose={() => setVisitsOpen(false)} />
          </>
        )}
      </ScrollView>
      <StatusBarScrim />
      <AsmMenuDrawer visible={menuOpen} onClose={() => setMenuOpen(false)} fullName={fullName} subtitle={areaSummary} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.porcelain },
  flex: { flex: 1 },
  content: { gap: spacing.md },
  spinner: { marginVertical: spacing.xl },
});
