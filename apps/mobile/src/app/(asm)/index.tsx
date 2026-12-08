import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { HomeHeader } from "../../components/home-header";
import { ActionTile, Badge, Card, Grid, ProgressBar, SectionTitle, StatCard, type Tone } from "../../components/home-ui";
import { formatRate, formatRatio } from "../../home/kpi";
import { buildAsmHome, type BellCardView, type TeamMrRow, type TeamRouteStatus } from "../../home/asm-home-state";
import { useAsmHome, useNotificationsSnapshot, useTerritory, useUnreadCount } from "../../home/use-home-data";
import { useSession } from "../../session/session-context";
import { colors, radii, spacing, touchTarget, typography } from "../../theme/tokens";

const BELL_TICK_MS = 15_000;

const TEAM_STATUS: Record<TeamRouteStatus, { label: string; tone: Tone }> = {
  PLANNED: { label: "Planned", tone: "info" },
  ON_ROUTE: { label: "On Route", tone: "warning" },
  COMPLETED: { label: "Completed", tone: "success" },
  NO_ROUTE: { label: "No Route", tone: "danger" },
  OFF_DAY: { label: "Off Day", tone: "slate" },
  UNKNOWN: { label: "—", tone: "neutral" },
};

/** ASM Home: team management and joint visits only. ASMs do not run solo routes, so there is no "own route" card. */
export default function AsmHome() {
  const router = useRouter();
  const { actions } = useSession();
  const asm = useAsmHome();
  const territory = useTerritory();
  const notifications = useNotificationsSnapshot();
  const unread = useUnreadCount();
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [selectedCard, setSelectedCard] = useState<BellCardView | null>(null);

  const source = asm.loaded?.data ?? null;
  const view = useMemo(() => (source ? buildAsmHome(source, now) : null), [source, now]);
  const hasBell = (view?.bellCards.length ?? 0) > 0;

  // Keep the 30-minute countdowns honest while the screen is open (and drop cards the moment they expire).
  useEffect(() => {
    if (!source || source.bell_cards.length === 0) return;
    const timer = setInterval(() => setNow(new Date()), BELL_TICK_MS);
    return () => clearInterval(timer);
  }, [source]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([actions.refreshBootstrap(), asm.refetch(), territory.refetch(), notifications.refetch()]);
      setNow(new Date());
    } finally {
      setRefreshing(false);
    }
  }, [actions, asm, territory, notifications]);

  const openApprovals = () => router.push("/(asm)/approvals");

  return (
    <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
      <HomeHeader role="ASM" />
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} colors={[colors.brand]} tintColor={colors.brand} />}
      >
        {asm.loaded?.fromCache ? <Banner tone="info" message="Offline. Showing your team's numbers saved earlier. Pull down to refresh." /> : null}
        {!view ? (
          asm.error ? (
            <Banner tone="warning" title="Couldn't load your team" message="Pull down to try again. Team numbers need a connection the first time." />
          ) : (
            <ActivityIndicator style={styles.spinner} size="large" color={colors.brand} />
          )
        ) : null}

        {view && hasBell ? (
          <View style={styles.section}>
            <SectionTitle>Joint Visit Alerts</SectionTitle>
            {view.bellCards.map((card) => (
              <BellCard key={card.id} card={card} onPress={() => setSelectedCard(card)} />
            ))}
          </View>
        ) : null}

        {view ? (
          <>
            <View style={styles.section}>
              <SectionTitle>Pending Approvals</SectionTitle>
              <View style={styles.row}>
                <ApprovalTile
                  label="Ad-Hoc Stops"
                  value={view.approvals.adHocCount === null ? "—" : String(view.approvals.adHocCount)}
                  caption="urgent stops"
                  hot={(view.approvals.adHocCount ?? 0) > 0}
                  onPress={openApprovals}
                />
                <ApprovalTile
                  label="New Doctor / Chemist"
                  value={`${view.approvals.newEntityCount}${view.approvals.newEntityCountCapped ? "+" : ""}`}
                  caption="new entries"
                  hot={view.approvals.newEntityCount > 0}
                  onPress={openApprovals}
                />
              </View>
            </View>

            <View style={styles.section}>
              <SectionTitle>Team Scorecard</SectionTitle>
              <View style={styles.row}>
                <StatCard
                  label="Team Visits Today"
                  value={formatRatio(view.kpi.teamVisitsToday?.done ?? null, view.kpi.teamVisitsToday?.planned ?? null)}
                  caption="completed / planned"
                />
                <StatCard label="MTD Team Visits" value={view.kpi.mtdTeamVisits === null ? "—" : String(view.kpi.mtdTeamVisits)} caption="this month" />
              </View>
              <View style={styles.row}>
                <StatCard label="Team Met Rate" value={formatRate(view.kpi.teamMetRate)} caption="of visits" />
                <StatCard
                  label="MR Route Coverage"
                  value={view.coverage ? `${view.coverage.planned} / ${view.coverage.total}` : "—"}
                  caption={view.coverage ? (view.coverage.unscheduled > 0 ? `${view.coverage.unscheduled} MR${view.coverage.unscheduled === 1 ? "" : "s"} not planned today` : "MRs planned today") : "MRs planned today"}
                  tone={view.coverage && view.coverage.unscheduled > 0 ? "warning" : "neutral"}
                />
              </View>
              {view.stale ? <Text style={styles.note}>Today&apos;s numbers are from an earlier day. Pull down when online.</Text> : null}
            </View>

            <View style={styles.section}>
              <SectionTitle>My Team Today</SectionTitle>
              {view.team.length === 0 ? (
                <Card>
                  <Text style={styles.muted}>No MRs are reporting to you yet.</Text>
                </Card>
              ) : (
                <Card style={styles.teamCard}>
                  {view.team.map((row, index) => (
                    <TeamRow key={row.mrId} row={row} divider={index > 0} />
                  ))}
                </Card>
              )}
              {view.teamTruncated ? <Text style={styles.note}>Showing the first 100 MRs on your team.</Text> : null}
            </View>
          </>
        ) : null}

        <View style={styles.section}>
          <SectionTitle>Shortcuts</SectionTitle>
          <Grid>
            <ActionTile label="Route Planner" icon="map-outline" onPress={() => router.push("/(asm)/routes")} />
            <ActionTile label="Add Doctor / Chemist" icon="add-circle-outline" onPress={() => router.push("/(asm)/add-entity")} />
            <ActionTile label="Directory" icon="people-outline" onPress={() => router.push("/(asm)/directory")} />
            <ActionTile label="My Planner" icon="calendar-outline" onPress={() => router.push("/(asm)/planner")} />
            <ActionTile label="Notifications" icon="notifications-outline" badge={unread} onPress={() => router.push("/(asm)/notifications")} />
          </Grid>
        </View>
      </ScrollView>

      <BellSheet card={selectedCard} onClose={() => setSelectedCard(null)} />
    </SafeAreaView>
  );
}

function BellCard({ card, onPress }: { card: BellCardView; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Joint visit alert. ${card.mrName} at ${card.targetName}. ${card.minutesLeft} minutes left.`}
      onPress={onPress}
      style={({ pressed }) => [styles.bell, pressed && styles.bellPressed]}
    >
      <View style={styles.bellTop}>
        <Badge label="Joint Visit" tone="danger" icon="notifications" />
        <Badge label={`${card.minutesLeft}m left`} tone={card.minutesLeft <= 5 ? "danger" : "warning"} icon="time-outline" />
      </View>
      <Text style={styles.bellMr} numberOfLines={1}>
        {card.mrName}
      </Text>
      <Text style={styles.bellTarget} numberOfLines={2}>
        {card.targetName} • {card.targetType === "DOCTOR" ? "Doctor" : "Chemist"}
      </Text>
      {card.microAreaName ? (
        <View style={styles.bellMicro}>
          <Ionicons name="location-outline" size={14} color={colors.textMuted} />
          <Text style={styles.bellMicroText} numberOfLines={1}>
            {card.microAreaName}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function ApprovalTile({ label, value, caption, hot, onPress }: { label: string; value: string; caption: string; hot: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value} pending. Open approvals.`}
      onPress={onPress}
      style={({ pressed }) => [styles.approval, hot && styles.approvalHot, pressed && styles.approvalPressed]}
    >
      <Text style={styles.approvalLabel} numberOfLines={2}>
        {label}
      </Text>
      <Text style={[styles.approvalValue, hot && { color: colors.warning }]}>{value}</Text>
      <Text style={styles.approvalCaption}>{caption} pending</Text>
    </Pressable>
  );
}

function TeamRow({ row, divider }: { row: TeamMrRow; divider: boolean }) {
  const badge = TEAM_STATUS[row.status];
  const showProgress = row.stopsTotal > 0;
  return (
    <View style={[styles.teamRow, divider && styles.teamDivider]} accessible accessibilityLabel={`${row.name}. ${row.benched ? "Benched" : row.areaNames.join(", ")}. ${badge.label}${showProgress ? `, ${row.stopsCompleted} of ${row.stopsTotal} stops` : ""}`}>
      <View style={styles.teamTop}>
        <Text style={styles.teamName} numberOfLines={1}>
          {row.name}
        </Text>
        <Badge label={badge.label} tone={badge.tone} />
      </View>
      <View style={styles.teamTop}>
        {row.benched ? <Badge label="Benched" tone="warning" /> : <Text style={styles.teamAreas} numberOfLines={1}>{row.areaNames.length > 0 ? row.areaNames.join(", ") : `${row.assignedAreaCount} area${row.assignedAreaCount === 1 ? "" : "s"}`}</Text>}
        {showProgress ? <Text style={styles.teamProgress}>{row.stopsCompleted}/{row.stopsTotal}</Text> : null}
      </View>
      {showProgress ? <ProgressBar progress={row.stopsCompleted / row.stopsTotal} label={`${row.stopsCompleted} of ${row.stopsTotal} stops`} /> : null}
    </View>
  );
}

function BellSheet({ card, onClose }: { card: BellCardView | null; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={card !== null} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={styles.backdropFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.sm }]}>
          <View style={styles.grabber} />
          {card ? (
            <>
              <Badge label={`${card.minutesLeft}m left in joint-visit window`} tone="warning" icon="time-outline" />
              <Text style={styles.sheetTitle} accessibilityRole="header">
                {card.mrName}
              </Text>
              <Text style={styles.sheetBody}>
                {card.targetName} • {card.targetType === "DOCTOR" ? "Doctor" : "Chemist"}
                {card.microAreaName ? ` • ${card.microAreaName}` : ""}
              </Text>
              <Banner tone="info" message="3-second ASM GPS verification & private coaching notes unlock in Step 4.9" />
              <Button label="Close" variant="secondary" onPress={onClose} />
            </>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl },
  spinner: { marginVertical: spacing.xl },
  section: { gap: spacing.sm },
  row: { flexDirection: "row", gap: spacing.sm },
  note: { ...typography.caption, color: colors.textMuted },
  muted: { ...typography.body, color: colors.textMuted },
  bell: { backgroundColor: colors.dangerTint, borderColor: colors.danger, borderWidth: 2, borderRadius: radii.lg, padding: spacing.md, gap: spacing.xxs, minHeight: touchTarget.comfortable },
  bellPressed: { opacity: 0.85 },
  bellTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  bellMr: { ...typography.heading, color: colors.text },
  bellTarget: { ...typography.bodyStrong, color: colors.text },
  bellMicro: { flexDirection: "row", alignItems: "center", gap: 4 },
  bellMicroText: { ...typography.caption, color: colors.textMuted, flexShrink: 1 },
  approval: { flex: 1, minWidth: 0, minHeight: touchTarget.comfortable + spacing.xl, backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 2, borderRadius: radii.lg, padding: spacing.md, gap: spacing.xxs, justifyContent: "center" },
  approvalHot: { borderColor: colors.warning, backgroundColor: colors.warningTint },
  approvalPressed: { opacity: 0.85 },
  approvalLabel: { ...typography.label, color: colors.textMuted },
  approvalValue: { fontSize: 34, lineHeight: 40, fontWeight: "800", color: colors.text },
  approvalCaption: { ...typography.caption, color: colors.textMuted },
  teamCard: { gap: 0, padding: 0 },
  teamRow: { padding: spacing.md, gap: spacing.xs },
  teamDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  teamTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  teamName: { ...typography.bodyStrong, color: colors.text, flex: 1 },
  teamAreas: { ...typography.caption, color: colors.textMuted, flex: 1 },
  teamProgress: { ...typography.label, color: colors.text },
  backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: "flex-end" },
  backdropFill: { flex: 1 },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: radii.lg, borderTopRightRadius: radii.lg, padding: spacing.lg, gap: spacing.sm },
  grabber: { alignSelf: "center", width: 44, height: 5, borderRadius: 3, backgroundColor: colors.border },
  sheetTitle: { ...typography.title, color: colors.text },
  sheetBody: { ...typography.body, color: colors.textMuted },
});
