import Ionicons from "@expo/vector-icons/Ionicons";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { Badge } from "../../components/home-ui";
import { PageScreen } from "../../components/page-screen";
import { PressableScale } from "../../components/pressable-scale";
import { splitEod, type TeamMrRow } from "../../home/asm-home-state";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { colors, fontScale, spacing, tabularNums, touchTarget, typography } from "../../theme/tokens";
import { formatIstDateLabel, getCurrentIstDateString } from "../../utils/ist-date";
import { TEAM_STATUS } from "./asm-labels";
import { AsmHomeSection } from "./asm-home-section";
import { useAsmHomeView } from "./use-asm-home-view";

type RowActions = { onOpen: (row: TeamMrRow) => void; onMessage: (row: TeamMrRow) => void };

/** Today's team EOD status: who ended their route (submitted) and who still owes one; a row opens that MR's EOD report. */
export function AsmEodReportsScreen() {
  const open = useGuardedNavigate();
  const home = useAsmHomeView();
  const pull = useUserRefresh(home.refetch);
  const view = home.view;
  const split = view && !view.stale ? splitEod(view.team) : null;
  const actions: RowActions = {
    onOpen: (row) => open(`/(asm)/mr/${row.mrId}/eod`),
    onMessage: (row) => open(`/(asm)/messages/${row.mrId}`),
  };

  return (
    <PageScreen
      title="EOD Reports"
      subtitle={`Today · ${formatIstDateLabel(getCurrentIstDateString())}`}
      showBack
      backFallback="/(asm)/(tabs)"
      refreshing={pull.refreshing}
      onRefresh={() => void pull.refresh()}
    >
      {home.loaded?.fromCache ? <Banner tone="info" message="Offline. Showing your team's status saved earlier. Pull down to refresh." /> : null}
      {!view ? (
        home.error ? (
          <Banner tone="warning" title="Couldn't load your team" message="Pull down to try again." />
        ) : (
          <ActivityIndicator style={styles.spinner} size="large" color={colors.goldText} />
        )
      ) : !split ? (
        <Banner tone="info" message="These numbers are from an earlier day. Pull down when online to see today's EODs." />
      ) : (
        <>
          <Group title={`Pending (${split.pending.length})`} rows={split.pending} empty="Every started route has ended." actions={actions} />
          <Group title={`Submitted (${split.submitted.length})`} rows={split.submitted} empty="No EOD submitted yet today." actions={actions} />
          {split.noEod.length > 0 ? <Group title={`No EOD Due (${split.noEod.length})`} rows={split.noEod} empty="" actions={actions} /> : null}
          <Text style={styles.note}>An EOD is submitted when the MR ends today&apos;s route. Tap an MR to open their Daily EOD Report.</Text>
        </>
      )}
    </PageScreen>
  );
}

function Group({ title, rows, empty, actions }: { title: string; rows: readonly TeamMrRow[]; empty: string; actions: RowActions }) {
  return (
    <AsmHomeSection title={title} cardStyle={styles.card}>
      {rows.length === 0 ? <Text style={styles.empty}>{empty}</Text> : null}
      {rows.map((row, index) => (
        <EodRow key={row.mrId} row={row} divider={index > 0} onOpen={() => actions.onOpen(row)} onMessage={() => actions.onMessage(row)} />
      ))}
    </AsmHomeSection>
  );
}

function EodRow({ row, divider, onOpen, onMessage }: { row: TeamMrRow; divider: boolean; onOpen: () => void; onMessage: () => void }) {
  const badge = TEAM_STATUS[row.status];
  const area = row.benched ? "Benched · no Area" : row.areaNames.length > 0 ? row.areaNames.join(", ") : "—";
  const progress = row.planned > 0 ? `${row.met} / ${row.planned} targets met` : "No targets planned";
  return (
    <View style={[styles.row, divider && styles.divider]}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${row.name}. ${area}. ${badge.label}. ${progress}.`}
        accessibilityHint={`Opens ${row.name}'s Daily EOD Report`}
        onPress={onOpen}
        containerStyle={styles.main}
        style={styles.mainInner}
      >
        <View style={styles.rowText}>
          <View style={styles.rowTop}>
            <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {row.name}
            </Text>
            <Badge label={badge.label} tone={badge.tone} />
          </View>
          <Text style={styles.area} numberOfLines={1}>
            {area}
          </Text>
          <Text style={styles.progress}>{progress}</Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color={colors.chevronMuted} />
      </PressableScale>
      <PressableScale accessibilityRole="button" accessibilityLabel={`Message ${row.name}`} onPress={onMessage} hitSlop={4} style={styles.message}>
        <Ionicons name="chatbubble-ellipses-outline" size={20} color={colors.goldText} />
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  spinner: { marginVertical: spacing.xl },
  card: { padding: 0, gap: 0 },
  empty: { ...typography.body, color: colors.textMuted, padding: spacing.md },
  note: { ...typography.caption, color: colors.textMuted },
  row: { flexDirection: "row", alignItems: "center", paddingRight: spacing.xxs },
  divider: { borderTopWidth: 1, borderTopColor: colors.hairlineWarm },
  main: { flex: 1, minWidth: 0, alignSelf: "stretch" },
  mainInner: { flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: spacing.md, paddingLeft: spacing.md, paddingRight: spacing.xxs },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  name: { ...typography.bodyStrong, color: colors.text, flexShrink: 1 },
  area: { ...typography.caption, color: colors.textSecondary },
  progress: { ...typography.caption, ...tabularNums, color: colors.text },
  message: { minWidth: touchTarget.min, minHeight: touchTarget.min, alignItems: "center", justifyContent: "center" },
});
