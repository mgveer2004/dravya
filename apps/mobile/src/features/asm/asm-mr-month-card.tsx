import Ionicons from "@expo/vector-icons/Ionicons";
import type { MrProfileMonthly, MrProfileTarget } from "@dravya/shared";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../components/pressable-scale";
import { colors, fontScale, radii, shadows, spacing, tabularNums, touchTarget, typography } from "../../theme/tokens";
import { formatInr } from "../performance/format";
import {
  describeTargetState,
  formatMonthLabel,
  formatOrders,
  formatPlannedHit,
  formatVisitSplit,
  targetProgress,
  type ProfileLoadError,
  type ProfileMonthKind,
  type ProfileMonthNav,
  type TargetState,
} from "./asm-mr-profile";

/** The month whose numbers are on screen; while a new month loads it is still the previous one (dimmed). */
export type MonthCardData = { monthYear: string; kind: ProfileMonthKind; monthly: MrProfileMonthly; target: MrProfileTarget | null };

type Props = {
  nav: ProfileMonthNav;
  onOlder: () => void;
  onNewer: () => void;
  month: MonthCardData | null;
  loading: boolean;
  /** The selected month failed to load (the previous month's numbers are hidden rather than mislabelled). */
  error: ProfileLoadError | null;
  onRetry: () => void;
  onTarget: () => void;
};

/** Monthly POB, target governance and KPIs on the espresso card shared with ASM Home's Month to Date strip. */
export function AsmMrMonthCard({ nav, onOlder, onNewer, month, loading, error, onRetry, onTarget }: Props) {
  return (
    <View style={styles.card}>
      <View style={styles.switcher}>
        <MonthStep icon="chevron-back" label="Previous month" disabled={!nav.canGoOlder} onPress={onOlder} />
        <View style={styles.monthCenter} accessible accessibilityRole="header" accessibilityLabel={`${nav.label}, ${nav.chipLabel}`}>
          <Text style={styles.monthTitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {nav.label}
          </Text>
          <View style={styles.chip}>
            <Text style={styles.chipText} maxFontSizeMultiplier={fontScale.header}>
              {nav.chipLabel}
            </Text>
          </View>
          {loading ? <ActivityIndicator size="small" color={colors.espressoGold} /> : null}
        </View>
        <MonthStep icon="chevron-forward" label="Next month" disabled={!nav.canGoNewer} onPress={onNewer} />
      </View>
      <View style={styles.hairline} />
      {error && !loading ? (
        <View style={styles.errorBox}>
          <Text style={styles.sand}>{error.message}</Text>
          {error.canRetry ? <GoldButton label="Retry" icon="refresh" onPress={onRetry} /> : null}
        </View>
      ) : month ? (
        <View style={[styles.body, loading && styles.bodyLoading]} pointerEvents={loading ? "none" : "auto"}>
          {month.kind === "NEXT" ? <NextMonth month={month} onTarget={onTarget} /> : <MonthActuals month={month} onTarget={onTarget} />}
        </View>
      ) : (
        <ActivityIndicator style={styles.spinner} color={colors.espressoGold} />
      )}
    </View>
  );
}

function NextMonth({ month, onTarget }: { month: MonthCardData; onTarget: () => void }) {
  const state = describeTargetState(month.target, month.kind);
  const { target } = month;
  if (!target) {
    return (
      <>
        <Text style={styles.sand}>{`No POB target set for ${formatMonthLabel(month.monthYear)} yet.`}</Text>
        <TargetActions state={state} onTarget={onTarget} />
      </>
    );
  }
  return (
    <>
      <Text style={styles.eyebrow} maxFontSizeMultiplier={fontScale.header}>
        Next Month POB Target
      </Text>
      <Text style={styles.bigValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={fontScale.kpi}>
        {formatInr(target.pob_target)}
      </Text>
      <Text style={styles.sand} numberOfLines={1}>{`Set by ${target.set_by_name}`}</Text>
      <TargetActions state={state} onTarget={onTarget} />
    </>
  );
}

function MonthActuals({ month, onTarget }: { month: MonthCardData; onTarget: () => void }) {
  const { monthly, target } = month;
  const state = describeTargetState(target, month.kind);
  const { achievementPct, progressRatio } = targetProgress(monthly, target);
  const hasTarget = target !== null && target.pob_target > 0;
  const sub = target ? `of ${formatInr(target.pob_target)} · ${formatOrders(monthly.pob_orders_count)}` : formatOrders(monthly.pob_orders_count);
  return (
    <>
      <View style={styles.pobHead}>
        <Text style={styles.eyebrow} maxFontSizeMultiplier={fontScale.header}>
          {month.kind === "CURRENT" ? "Month to Date POB" : "Monthly POB"}
        </Text>
        {achievementPct !== null ? (
          <View style={[styles.pill, achievementPct >= 100 && styles.pillAchieved]}>
            <Text style={[styles.pillText, achievementPct >= 100 && styles.pillTextAchieved]} maxFontSizeMultiplier={fontScale.header}>
              {`${achievementPct}% achieved`}
            </Text>
          </View>
        ) : null}
      </View>
      <View accessible accessibilityLabel={`POB ${formatInr(monthly.pob_total_inr)}, ${sub}`}>
        <Text style={styles.bigValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={fontScale.kpi}>
          {formatInr(monthly.pob_total_inr)}
        </Text>
        <Text style={styles.sand} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {sub}
        </Text>
      </View>
      {hasTarget ? (
        <View
          style={styles.track}
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel="POB target progress"
          accessibilityValue={{ min: 0, max: 100, now: Math.round(progressRatio * 100) }}
        >
          <View style={[styles.fill, { width: `${progressRatio * 100}%` }]} />
        </View>
      ) : null}
      <TargetActions state={state} onTarget={onTarget} />
      <View style={styles.hairline} />
      <View style={styles.kpis}>
        <Kpi label="Visits Met" value={String(monthly.total_visits_met)} sub={formatVisitSplit(monthly)} />
        <View style={styles.kpiDivider} />
        <Kpi label="Planned" value={`${monthly.planned_completed}/${monthly.planned_targets}`} sub={formatPlannedHit(monthly)} />
        <View style={styles.kpiDivider} />
        <Kpi label="Joint Visits" value={monthly.joint_visits_count === null ? "—" : String(monthly.joint_visits_count)} sub="with ASM" />
      </View>
    </>
  );
}

function TargetActions({ state, onTarget }: { state: TargetState; onTarget: () => void }) {
  if (state.mode === "UNSET") {
    return (
      <View style={styles.actions}>
        <GoldButton label={state.ctaLabel ?? "+ Set POB Target"} onPress={onTarget} />
        {state.helperText ? <Text style={styles.helper}>{state.helperText}</Text> : null}
      </View>
    );
  }
  if (state.mode === "EDITABLE") {
    return (
      <View style={styles.actionsRow}>
        <PressableScale accessibilityRole="button" accessibilityLabel={`${state.ctaLabel}, ${state.helperText}`} onPress={onTarget} style={styles.editButton}>
          <Ionicons name="create-outline" size={16} color={colors.espressoGold} />
          <Text style={styles.editText} maxFontSizeMultiplier={fontScale.header}>
            {state.ctaLabel}
          </Text>
        </PressableScale>
        <Text style={styles.helper} numberOfLines={1}>
          {state.helperText}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.badge} accessible accessibilityLabel={state.badgeLabel ?? undefined}>
      <Ionicons name={state.mode === "LOCKED" ? "lock-closed-outline" : "time-outline"} size={14} color={colors.onEspressoMuted} />
      <Text style={styles.badgeText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {state.badgeLabel}
      </Text>
    </View>
  );
}

function GoldButton({ label, icon, onPress }: { label: string; icon?: keyof typeof Ionicons.glyphMap; onPress: () => void }) {
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={label.replace("+", "").trim()} onPress={onPress} style={styles.goldButton}>
      {icon ? <Ionicons name={icon} size={16} color={colors.espresso} /> : null}
      <Text style={styles.goldButtonText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
    </PressableScale>
  );
}

function MonthStep({ icon, label, disabled, onPress }: { icon: "chevron-back" | "chevron-forward"; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.step, disabled && styles.stepDisabled]}
    >
      <Ionicons name={icon} size={20} color={colors.onEspresso} />
    </PressableScale>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <View style={styles.kpi} accessible accessibilityLabel={`${label}: ${value}. ${sub}`}>
      <Text style={styles.kpiValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={fontScale.kpi}>
        {value}
      </Text>
      <Text style={styles.kpiLabel} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
        {label}
      </Text>
      <Text style={styles.kpiSub} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
        {sub}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: spacing.md,
    gap: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.espresso,
    borderWidth: 1,
    borderColor: colors.espressoBorder,
    ...shadows.card,
  },
  switcher: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  step: {
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.espressoBorder,
  },
  stepDisabled: { opacity: 0.3 },
  monthCenter: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.xs },
  monthTitle: { ...typography.title, ...tabularNums, color: colors.onEspresso, flexShrink: 1 },
  chip: { paddingHorizontal: spacing.xs, paddingVertical: 2, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.espressoBorder, backgroundColor: colors.espressoDivider },
  chipText: { ...typography.micro, color: colors.espressoGold, textTransform: "uppercase", letterSpacing: 0.6 },
  hairline: { height: 1, backgroundColor: colors.espressoDivider },
  body: { gap: spacing.sm },
  bodyLoading: { opacity: 0.45 },
  spinner: { marginVertical: spacing.lg },
  errorBox: { gap: spacing.sm, alignItems: "flex-start" },
  eyebrow: { ...typography.eyebrow, color: colors.espressoGold },
  pobHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  pill: { paddingHorizontal: spacing.xs, paddingVertical: 3, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.espressoBorder, backgroundColor: colors.espressoDivider },
  pillAchieved: { backgroundColor: colors.espressoGold, borderColor: colors.espressoGold },
  pillText: { ...typography.micro, ...tabularNums, color: colors.onEspresso },
  pillTextAchieved: { color: colors.espresso },
  bigValue: { fontSize: 34, lineHeight: 40, fontWeight: "700", letterSpacing: -0.5, color: colors.espressoGold, ...tabularNums },
  sand: { ...typography.caption, ...tabularNums, color: colors.onEspressoMuted },
  track: { height: 8, borderRadius: radii.pill, backgroundColor: colors.espressoDivider, overflow: "hidden" },
  fill: { height: 8, borderRadius: radii.pill, backgroundColor: colors.espressoGold },
  actions: { gap: spacing.xs, alignItems: "flex-start" },
  actionsRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  goldButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xxs,
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.espressoGold,
  },
  goldButtonText: { ...typography.button, color: colors.espresso },
  editButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.espressoBorder,
  },
  editText: { ...typography.label, color: colors.espressoGold },
  helper: { ...typography.caption, color: colors.onEspressoMuted, flexShrink: 1 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
    gap: spacing.xxs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.espressoBorder,
  },
  badgeText: { ...typography.caption, color: colors.onEspressoMuted, flexShrink: 1 },
  kpis: { flexDirection: "row", alignItems: "stretch" },
  kpi: { flex: 1, minWidth: 0, alignItems: "center", gap: 2, paddingHorizontal: spacing.xxs },
  kpiDivider: { width: 1, alignSelf: "stretch", backgroundColor: colors.espressoDivider },
  kpiValue: { ...typography.kpi, color: colors.onEspresso },
  kpiLabel: { ...typography.caption, color: colors.onEspressoMuted },
  kpiSub: { ...typography.micro, ...tabularNums, color: colors.onEspressoMuted },
});
