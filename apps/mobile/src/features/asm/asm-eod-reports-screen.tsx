import Ionicons from "@expo/vector-icons/Ionicons";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { Badge } from "../../components/home-ui";
import { PageScreen } from "../../components/page-screen";
import { PressableScale } from "../../components/pressable-scale";
import { splitEod, type TeamMrRow } from "../../home/asm-home-state";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../theme/tokens";
import { formatIstDateLabel, getCurrentIstDateString } from "../../utils/ist-date";
import { TEAM_STATUS } from "./asm-labels";
import { AsmHomeSection } from "./asm-home-section";
import { useAsmHomeView } from "./use-asm-home-view";

/** Today's team EOD status: who ended their route (submitted) and who still owes one, each a tap from a message. */
export function AsmEodReportsScreen() {
  const open = useGuardedNavigate();
  const home = useAsmHomeView();
  const pull = useUserRefresh(home.refetch);
  const view = home.view;
  const split = view && !view.stale ? splitEod(view.team) : null;
  const message = (row: TeamMrRow) => open(`/(asm)/messages/${row.mrId}`);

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
          <Group title={`Pending (${split.pending.length})`} rows={split.pending} empty="Every started route has ended." onMessage={message} />
          <Group title={`Submitted (${split.submitted.length})`} rows={split.submitted} empty="No EOD submitted yet today." onMessage={message} />
          {split.noEod.length > 0 ? <Group title={`No EOD Due (${split.noEod.length})`} rows={split.noEod} empty="" onMessage={message} /> : null}
          <Text style={styles.note}>An EOD is submitted when the MR ends today&apos;s route. The per-MR EOD breakdown opens here in Step 5.5.</Text>
        </>
      )}
    </PageScreen>
  );
}

function Group({ title, rows, empty, onMessage }: { title: string; rows: readonly TeamMrRow[]; empty: string; onMessage: (row: TeamMrRow) => void }) {
  return (
    <AsmHomeSection title={title} cardStyle={styles.card}>
      {rows.length === 0 ? <Text style={styles.empty}>{empty}</Text> : null}
      {rows.map((row, index) => (
        <EodRow key={row.mrId} row={row} divider={index > 0} onMessage={() => onMessage(row)} />
      ))}
    </AsmHomeSection>
  );
}

function EodRow({ row, divider, onMessage }: { row: TeamMrRow; divider: boolean; onMessage: () => void }) {
  const badge = TEAM_STATUS[row.status];
  const area = row.benched ? "Benched · no Area" : row.areaNames.length > 0 ? row.areaNames.join(", ") : "—";
  const progress = row.planned > 0 ? `${row.met} / ${row.planned} targets met` : "No targets planned";
  return (
    <View style={[styles.row, divider && styles.divider]}>
      <View style={styles.rowText} accessible accessibilityLabel={`${row.name}. ${area}. ${badge.label}. ${progress}.`}>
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
      <PressableScale accessibilityLabel={`Message ${row.name}`} onPress={onMessage} style={styles.messageButton}>
        <Ionicons name="chatbubble-ellipses-outline" size={16} color={colors.goldText} />
        <Text style={styles.messageText} maxFontSizeMultiplier={fontScale.header}>
          Message MR
        </Text>
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  spinner: { marginVertical: spacing.xl },
  card: { padding: 0, gap: 0 },
  empty: { ...typography.body, color: colors.textMuted, padding: spacing.md },
  note: { ...typography.caption, color: colors.textMuted },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: spacing.md },
  divider: { borderTopWidth: 1, borderTopColor: colors.hairlineWarm },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  name: { ...typography.bodyStrong, color: colors.text, flexShrink: 1 },
  area: { ...typography.caption, color: colors.textSecondary },
  progress: { ...typography.caption, ...tabularNums, color: colors.text },
  messageButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 40,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  messageText: { ...typography.label, color: colors.goldText },
});
