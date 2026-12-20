import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Badge } from "../../components/home-ui";
import { PressableScale } from "../../components/pressable-scale";
import { rankTeam, type RankedTeamRow, type TeamMetric, type TeamMrRow } from "../../home/asm-home-state";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { colors, fontScale, radii, spacing, tabularNums, touchTarget, typography } from "../../theme/tokens";
import { formatInr } from "../performance/format";
import { TEAM_STATUS } from "./asm-labels";
import { AsmHomeSection } from "./asm-home-section";
import { formatOrdersCount } from "./asm-todays-pob";

const METRICS: readonly { value: TeamMetric; label: string }[] = [
  { value: "VISITS", label: "Visits" },
  { value: "POB", label: "POB" },
];

/**
 * Ranked horizontal bars per MR (Visits met / planned, or today's POB), each with status and a Message shortcut. Both
 * metrics come from the cached team snapshot rows, so switching is instant and works offline.
 */
export function AsmTeamToday({ team, stale, truncated }: { team: readonly TeamMrRow[]; stale: boolean; truncated: boolean }) {
  const open = useGuardedNavigate();
  const [metric, setMetric] = useState<TeamMetric>("VISITS");
  const ranked = useMemo(() => rankTeam(team, metric), [team, metric]);

  return (
    <AsmHomeSection title="My Team Today" right={<MetricToggle value={metric} onChange={setMetric} />} cardStyle={styles.card}>
      {team.length === 0 ? <Text style={[styles.muted, styles.pad]}>No MRs are reporting to you yet.</Text> : null}
      {ranked.map((row, index) => (
        <TeamRow
          key={row.mrId}
          row={row}
          metric={metric}
          rank={index + 1}
          divider={index > 0}
          onOpen={() => open(`/(asm)/mr/${row.mrId}/eod`)}
          onMessage={() => open(`/(asm)/messages/${row.mrId}`)}
        />
      ))}
      {stale ? <Text style={[styles.note, styles.pad]}>These numbers are from an earlier day. Pull down when online.</Text> : null}
      {truncated ? <Text style={[styles.note, styles.pad]}>Showing the first 100 MRs on your team.</Text> : null}
    </AsmHomeSection>
  );
}

function MetricToggle({ value, onChange }: { value: TeamMetric; onChange: (next: TeamMetric) => void }) {
  return (
    <View style={styles.toggle} accessibilityRole="radiogroup">
      {METRICS.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={`Rank by ${option.label}`}
            onPress={() => onChange(option.value)}
            hitSlop={4}
            style={[styles.toggleOption, selected && styles.toggleActive]}
          >
            <Text style={[styles.toggleText, selected && styles.toggleTextActive]} maxFontSizeMultiplier={fontScale.header}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function metricText(row: RankedTeamRow, metric: TeamMetric): { value: string; sub: string | null } {
  if (metric === "POB") return { value: row.value === null ? "—" : formatInr(row.value), sub: formatOrdersCount(row.pobOrdersCount) };
  return { value: row.planned > 0 ? `${row.met} / ${row.planned} targets` : "No targets", sub: null };
}

type TeamRowProps = { row: RankedTeamRow; metric: TeamMetric; rank: number; divider: boolean; onOpen: () => void; onMessage: () => void };

function TeamRow({ row, metric, rank, divider, onOpen, onMessage }: TeamRowProps) {
  const badge = TEAM_STATUS[row.status];
  const area = row.benched ? "Benched · no Area" : row.areaNames.length > 0 ? row.areaNames.join(", ") : `${row.assignedAreaCount} area${row.assignedAreaCount === 1 ? "" : "s"}`;
  const { value, sub } = metricText(row, metric);
  return (
    <View style={[styles.row, divider && styles.divider]}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${rank}. ${row.name}. ${area}. ${badge.label}. ${value}${sub ? `, ${sub}` : ""}.`}
        accessibilityHint={`Opens ${row.name}'s Daily EOD Report`}
        onPress={onOpen}
        containerStyle={styles.rowMainHit}
        style={styles.rowMain}
      >
        <View style={styles.rowTop}>
          <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {row.name}
          </Text>
          <Text style={styles.value} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
            {value}
            {sub ? <Text style={styles.sub}>{` · ${sub}`}</Text> : null}
          </Text>
        </View>
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${Math.round(row.progress * 100)}%` }]} />
        </View>
        <View style={styles.rowBottom}>
          <Text style={styles.area} numberOfLines={1}>
            {area}
          </Text>
          <Badge label={badge.label} tone={badge.tone} />
        </View>
      </PressableScale>
      <PressableScale accessibilityRole="button" accessibilityLabel={`Message ${row.name}`} onPress={onMessage} style={styles.message}>
        <Ionicons name="chatbubble-ellipses-outline" size={20} color={colors.goldText} />
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 0, gap: 0 },
  pad: { padding: spacing.md },
  muted: { ...typography.body, color: colors.textMuted },
  note: { ...typography.caption, color: colors.textMuted },
  toggle: { flexDirection: "row", padding: 2, borderRadius: radii.pill, backgroundColor: colors.sectionSheet, borderWidth: 1, borderColor: colors.borderWarm },
  toggleOption: { minWidth: 60, minHeight: 40, paddingHorizontal: spacing.md, borderRadius: radii.pill, alignItems: "center", justifyContent: "center" },
  toggleActive: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.goldBorder },
  toggleText: { ...typography.label, color: colors.textSecondary },
  toggleTextActive: { color: colors.goldText },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.xs, paddingVertical: spacing.sm, paddingLeft: spacing.md, paddingRight: spacing.xs },
  divider: { borderTopWidth: 1, borderTopColor: colors.hairlineWarm },
  rowMainHit: { flex: 1, minWidth: 0 },
  rowMain: { gap: 6 },
  rowTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  name: { ...typography.bodyStrong, color: colors.text, flex: 1 },
  value: { ...typography.label, ...tabularNums, color: colors.text },
  sub: { ...typography.caption, color: colors.textSecondary },
  track: { height: 8, borderRadius: radii.pill, backgroundColor: colors.sectionSheet, overflow: "hidden" },
  fill: { height: "100%", borderRadius: radii.pill, backgroundColor: colors.gold },
  rowBottom: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  area: { ...typography.caption, color: colors.textSecondary, flex: 1 },
  message: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
});
