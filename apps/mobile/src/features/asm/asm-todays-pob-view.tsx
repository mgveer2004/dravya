import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { Badge, type Tone } from "../../components/home-ui";
import { PageScreen } from "../../components/page-screen";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { colors, fontScale, radii, shadows, spacing, tabularNums, typography } from "../../theme/tokens";
import { formatInr } from "../performance/format";
import { FilterPills } from "./asm-filter-pills";
import {
  buildTodaysPobViewModel,
  filterTodaysPobRows,
  formatOrdersCount,
  todaysPobSummaryLine,
  type TodaysPobFilter,
  type TodaysPobRow,
  type TodaysPobStatus,
  type TodaysPobSummary,
} from "./asm-todays-pob";
import { useAsmHomeView } from "./use-asm-home-view";

const STATUS_TONE: Record<TodaysPobStatus, Tone> = { ON_ROUTE: "success", ENDED: "slate", NOT_STARTED: "neutral", UNKNOWN: "neutral" };

const EMPTY_FILTER: Record<TodaysPobFilter, string> = {
  all: "No MRs assigned to your team yet.",
  with_pob: "No POB orders recorded yet today.",
  no_pob: "Every MR has recorded a POB order today.",
};

const rupees = (amount: number | null): string => (amount === null ? "—" : formatInr(amount));

/** Today's POB from valid met visits, team-wide and per MR, from the cached ASM Home snapshot and territory (no request of its own). */
export function AsmTodaysPobView() {
  const open = useGuardedNavigate();
  const home = useAsmHomeView();
  const [filter, setFilter] = useState<TodaysPobFilter>("all");
  const pull = useUserRefresh(() => home.refetch());

  const source = home.loaded?.data ?? null;
  const stale = home.view?.stale ?? false;
  const model = useMemo(() => (source ? buildTodaysPobViewModel(source, home.territory, { isStaleDay: stale }) : null), [source, home.territory, stale]);
  // Yesterday's snapshot (or a cache without per-MR POB) has nothing to filter by, so only the full list is offered.
  const filterable = model?.hasPobData ?? false;
  const activeFilter: TodaysPobFilter = filterable ? filter : "all";
  const rows = useMemo(() => (model ? filterTodaysPobRows(model.rows, activeFilter) : []), [model, activeFilter]);
  // Step 5.5 switches this to the MR EOD detail screen.
  const openMr = (mrId: string) => open(`/(asm)/messages/${mrId}`);

  return (
    <PageScreen
      title="Today's POB"
      subtitle="All valid met visits today"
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
          {filterable ? (
            <FilterPills
              value={activeFilter}
              onChange={setFilter}
              options={[
                { value: "all", label: `All (${model.counts.all})` },
                { value: "with_pob", label: `With POB (${model.counts.withPob})` },
                { value: "no_pob", label: `No POB (${model.counts.noPob})` },
              ]}
            />
          ) : null}
          <View style={styles.list}>
            {rows.length === 0 ? (
              <Text style={styles.empty}>{EMPTY_FILTER[activeFilter]}</Text>
            ) : (
              rows.map((row) => <MrPobCard key={row.mrId} row={row} showShare={model.summary.totalMrs > 1} onPress={() => openMr(row.mrId)} />)
            )}
          </View>
          {home.view?.teamTruncated ? <Text style={styles.note}>Showing the first 100 MRs on your team.</Text> : null}
        </>
      )}
    </PageScreen>
  );
}

function SummaryCard({ summary, stale }: { summary: TodaysPobSummary; stale: boolean }) {
  const headline = rupees(summary.totalInr);
  const meta = todaysPobSummaryLine(summary, stale);
  return (
    <View style={styles.card} accessible accessibilityLabel={`Team POB today: ${headline}. ${meta}.`}>
      <Text style={styles.eyebrow} maxFontSizeMultiplier={fontScale.header}>
        Team POB today
      </Text>
      <Text style={styles.headline} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={fontScale.kpi}>
        {headline}
      </Text>
      <Text style={styles.meta} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {meta}
      </Text>
    </View>
  );
}

function MrPobCard({ row, showShare, onPress }: { row: TodaysPobRow; showShare: boolean; onPress: () => void }) {
  const amount = rupees(row.pobTotalInr);
  const orders = formatOrdersCount(row.pobOrdersCount);
  const share = showShare && row.sharePct !== null ? `${row.sharePct}% of team` : null;

  return (
    <PressableScale
      accessibilityLabel={`${row.fullName}. ${row.areaLabel}. ${row.statusLabel}. POB ${amount}${orders ? `, ${orders}` : ""}${share ? `, ${share}` : ""}.`}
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
        <View style={styles.amountBlock}>
          <Text style={styles.amount} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={fontScale.kpi}>
            {amount}
          </Text>
          {orders || share ? (
            <View style={styles.amountMeta}>
              {orders ? (
                <Text style={styles.orders} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                  {orders}
                </Text>
              ) : null}
              {share ? <Badge label={share} tone="brand" /> : null}
            </View>
          ) : null}
        </View>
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
  headline: { ...typography.kpi, ...tabularNums, color: colors.text },
  meta: { ...typography.caption, ...tabularNums, color: colors.textSecondary },
  identity: { flex: 1, minWidth: 0 },
  name: { ...typography.bodyStrong, color: colors.text },
  area: { ...typography.caption, color: colors.textSecondary },
  amountBlock: { flex: 1, minWidth: 0, gap: 2 },
  amount: { ...typography.bodyStrong, ...tabularNums, color: colors.text },
  amountMeta: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  orders: { ...typography.caption, ...tabularNums, color: colors.textSecondary, flexShrink: 1 },
});
