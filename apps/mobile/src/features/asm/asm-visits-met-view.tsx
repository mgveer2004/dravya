import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { Badge, ProgressBar, type Tone } from "../../components/home-ui";
import { PageScreen } from "../../components/page-screen";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { colors, fontScale, radii, shadows, spacing, tabularNums, typography } from "../../theme/tokens";
import { FilterPills } from "./asm-filter-pills";
import {
  buildVisitsMetViewModel,
  filterVisitsMetRows,
  formatDoctorChemistSplit,
  type VisitsMetFilter,
  type VisitsMetRow,
  type VisitsMetStatus,
  type VisitsMetSummary,
} from "./asm-visits-met";
import { useAsmHomeView } from "./use-asm-home-view";

const STATUS_TONE: Record<VisitsMetStatus, Tone> = { ON_ROUTE: "success", ENDED: "slate", NOT_STARTED: "neutral", UNKNOWN: "neutral" };

const EMPTY_FILTER: Record<VisitsMetFilter, string> = {
  all: "No MRs assigned to your team yet.",
  with_visits: "No planned visits completed yet today.",
  zero_visits: "Every MR has logged at least one planned visit today.",
};

/** Planned targets met today, team-wide and per MR, from the cached ASM Home snapshot and territory (no request of its own). */
export function AsmVisitsMetView() {
  const open = useGuardedNavigate();
  const home = useAsmHomeView();
  const [filter, setFilter] = useState<VisitsMetFilter>("all");
  const pull = useUserRefresh(() => home.refetch());

  const source = home.loaded?.data ?? null;
  const stale = home.view?.stale ?? false;
  const model = useMemo(() => (source ? buildVisitsMetViewModel(source, home.territory, { isStaleDay: stale }) : null), [source, home.territory, stale]);
  // Yesterday's snapshot has no "today" counts to filter by, so only the full list is offered.
  const activeFilter: VisitsMetFilter = stale ? "all" : filter;
  const rows = useMemo(() => (model ? filterVisitsMetRows(model.rows, activeFilter) : []), [model, activeFilter]);
  // Step 5.5 switches this to the MR EOD detail screen.
  const openMr = (mrId: string) => open(`/(asm)/messages/${mrId}`);

  return (
    <PageScreen
      title="Visits Met"
      subtitle="Planned targets met today"
      showBack
      backFallback="/(asm)/(tabs)"
      refreshing={pull.refreshing}
      onRefresh={() => void pull.refresh()}
    >
      {home.loaded?.fromCache || stale ? <Banner tone="info" message="Showing offline data — pull down to refresh live status." /> : null}
      {!model ? (
        home.error ? (
          <Banner tone="warning" title="Couldn't load your team" message="Pull down to try again." />
        ) : (
          <ActivityIndicator style={styles.spinner} size="large" color={colors.goldText} />
        )
      ) : model.counts.all === 0 ? (
        <Text style={styles.empty}>{EMPTY_FILTER.all}</Text>
      ) : (
        <>
          <SummaryCard summary={model.summary} stale={stale} />
          {stale ? null : (
            <FilterPills
              value={activeFilter}
              onChange={setFilter}
              options={[
                { value: "all", label: `All (${model.counts.all})` },
                { value: "with_visits", label: `With Visits (${model.counts.withVisits})` },
                { value: "zero_visits", label: `Zero Visits (${model.counts.zeroVisits})` },
              ]}
            />
          )}
          <View style={styles.list}>
            {rows.length === 0 ? (
              <Text style={styles.empty}>{EMPTY_FILTER[activeFilter]}</Text>
            ) : (
              rows.map((row) => <MrProgressCard key={row.mrId} row={row} onPress={() => openMr(row.mrId)} />)
            )}
          </View>
          {home.view?.teamTruncated ? <Text style={styles.note}>Showing the first 100 MRs on your team.</Text> : null}
        </>
      )}
    </PageScreen>
  );
}

function SummaryCard({ summary, stale }: { summary: VisitsMetSummary; stale: boolean }) {
  const { met, planned, pct } = summary;
  const headline = met !== null && planned !== null ? `${met} / ${planned}` : "—";
  const pill = planned === null ? null : pct !== null ? `${pct}%` : "No routes planned";
  const split = formatDoctorChemistSplit(summary.doctorsMet, summary.chemistsMet) ?? (stale ? "—" : "Pull down to refresh split");
  const progress = met !== null && planned !== null && planned > 0 ? met / planned : 0;

  return (
    <View style={styles.card} accessible accessibilityLabel={`Team: ${headline} planned visits met${pill ? `, ${pill}` : ""}. ${split}.`}>
      <Text style={styles.eyebrow} maxFontSizeMultiplier={fontScale.header}>
        Team today
      </Text>
      <View style={styles.row}>
        <Text style={styles.headline} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={fontScale.kpi}>
          {headline}
        </Text>
        {pill ? <Badge label={pill} tone={pct !== null ? "brand" : "neutral"} /> : null}
      </View>
      <ProgressBar progress={progress} label={`${headline} planned visits met`} />
      <Text style={styles.split} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {split}
      </Text>
    </View>
  );
}

function MrProgressCard({ row, onPress }: { row: VisitsMetRow; onPress: () => void }) {
  const ratioLabel = row.met === null || row.planned === null ? "—" : row.planned === 0 ? "No route planned" : `${row.met} / ${row.planned}`;
  const split = formatDoctorChemistSplit(row.doctorsMet, row.chemistsMet) ?? "—";
  const pct = row.pct !== null ? `${row.pct}%` : null;

  return (
    <PressableScale
      accessibilityLabel={`${row.fullName}. ${row.areaLabel}. ${row.statusLabel}. ${ratioLabel}${pct ? `, ${pct}` : ""}. ${split}.`}
      accessibilityHint="Opens your chat with this MR"
      onPress={onPress}
      style={styles.card}
    >
      <View style={styles.row}>
        <View style={styles.identity}>
          <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {row.fullName}
          </Text>
          <Text style={styles.area} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {row.areaLabel}
          </Text>
        </View>
        <Badge label={row.statusLabel} tone={STATUS_TONE[row.status]} />
      </View>
      <View style={styles.row}>
        <Text style={styles.ratio} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
          {ratioLabel}
        </Text>
        {pct ? (
          <Text style={styles.pct} maxFontSizeMultiplier={fontScale.kpi}>
            {pct}
          </Text>
        ) : null}
      </View>
      <ProgressBar progress={row.progressRatio} label={`${ratioLabel} planned visits met`} />
      <View style={styles.row}>
        <Text style={styles.meta} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {split}
        </Text>
        <Ionicons name="chevron-forward" size={16} color={colors.chevronMuted} />
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  spinner: { marginVertical: spacing.xl },
  empty: { ...typography.body, color: colors.textMuted, paddingVertical: spacing.sm },
  note: { ...typography.caption, color: colors.textMuted },
  list: { gap: spacing.xs },
  card: {
    padding: spacing.md,
    gap: spacing.xs,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    ...shadows.card,
  },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  eyebrow: { ...typography.eyebrow, color: colors.goldText },
  headline: { ...typography.kpi, ...tabularNums, color: colors.text, flexShrink: 1 },
  split: { ...typography.caption, ...tabularNums, color: colors.textSecondary },
  identity: { flex: 1, minWidth: 0 },
  name: { ...typography.bodyStrong, color: colors.text },
  area: { ...typography.caption, color: colors.textSecondary },
  ratio: { ...typography.bodyStrong, ...tabularNums, color: colors.text, flexShrink: 1 },
  pct: { ...typography.label, ...tabularNums, color: colors.goldText },
  meta: { ...typography.caption, ...tabularNums, color: colors.textSecondary, flex: 1 },
});
