import Ionicons from "@expo/vector-icons/Ionicons";
import { Fragment } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing, tabularNums, typography } from "../../theme/tokens";
import type { GoalLine, HeroStat, PerformanceHero as ScorecardHero, TargetPace, TrendBadge } from "./screen-model";

const STAT_ICONS = {
  pob: "cash-outline",
  doctors: "medkit-outline",
  chemists: "storefront-outline",
} as const;

const TREND_LOOK: Record<TrendBadge["tone"], { bg: string; fg: string }> = {
  up: { bg: colors.trendUpBg, fg: colors.trendUpFg },
  down: { bg: colors.trendDownBg, fg: colors.trendDownFg },
  flat: { bg: colors.trendFlatBg, fg: colors.trendFlatFg },
  none: { bg: colors.trendFlatBg, fg: colors.trendFlatFg },
};

const PACE_LOOK: Record<TargetPace, { bg: string; fg: string; border: string }> = {
  "Target Achieved": { bg: colors.goldHero, fg: colors.goldInk, border: colors.goldHero },
  "On Track": { bg: colors.heroStrip, fg: colors.goldHighlight, border: colors.goldBorder },
  "Keep Pushing": { bg: "transparent", fg: colors.onCharcoal, border: colors.goldBorder },
};

/** Charcoal scorecard. Month progress, month actuals, and today's hustle are different cards. */
export function PerformanceHero({ hero, showMonthEyebrow = true }: { hero: ScorecardHero; showMonthEyebrow?: boolean }) {
  return (
    <View style={styles.card}>
      <View pointerEvents="none" style={styles.glow} />
      <View style={styles.content}>
        {hero.kind === "month-target" ? <MonthTarget hero={hero} showMonthEyebrow={showMonthEyebrow} /> : null}
        {hero.kind === "month-actuals" ? (
          <>
            {showMonthEyebrow ? <Text style={styles.eyebrow}>{hero.monthLabel}</Text> : null}
            <TrendPill trend={hero.trend} />
            <StatRow stats={hero.stats} />
          </>
        ) : null}
        {hero.kind === "today" ? (
          <>
            <Text style={styles.eyebrow}>Today</Text>
            <Text style={styles.title} maxFontSizeMultiplier={fontScale.header}>
              {hero.title}
            </Text>
            <StatRow stats={hero.stats} />
          </>
        ) : null}
      </View>
      {hero.kind !== "month-target" && hero.footnote ? <Text style={styles.footnote}>{hero.footnote}</Text> : null}
    </View>
  );
}

function MonthTarget({ hero, showMonthEyebrow }: { hero: Extract<ScorecardHero, { kind: "month-target" }>; showMonthEyebrow: boolean }) {
  const pace = hero.status ? PACE_LOOK[hero.status] : null;
  return (
    <>
      <View style={styles.head}>
        <View style={styles.headText}>
          {showMonthEyebrow ? <Text style={styles.eyebrow}>{hero.monthLabel}</Text> : null}
          <Text style={styles.title} maxFontSizeMultiplier={fontScale.header}>
            {hero.title}
          </Text>
          {hero.setByName ? (
            <Text style={styles.setBy} numberOfLines={1}>
              Set by {hero.setByName}
            </Text>
          ) : null}
        </View>
        {hero.achievementPercent !== null ? (
          <View style={styles.score}>
            <Text style={styles.scoreValue} maxFontSizeMultiplier={fontScale.kpi}>
              {hero.achievementPercent}
              <Text style={styles.scoreUnit}>%</Text>
            </Text>
            {hero.status && pace ? (
              <View style={[styles.pill, { backgroundColor: pace.bg, borderColor: pace.border }]}>
                <Text style={[styles.pillText, { color: pace.fg }]}>{hero.status}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      <TrendPill trend={hero.trend} />
      <View style={styles.goals}>
        {hero.goals.map((goal) => (
          <GoalBar key={goal.label} goal={goal} />
        ))}
      </View>
    </>
  );
}

function GoalBar({ goal }: { goal: GoalLine }) {
  return (
    <View style={styles.goal}>
      <View style={styles.goalRow}>
        <Text style={styles.goalLabel}>{goal.label}</Text>
        <Text style={styles.goalValue}>{goal.value}</Text>
      </View>
      {goal.percent !== null ? (
        <View style={styles.barRow}>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.min(goal.percent, 100)}%` }]} />
          </View>
          <Text style={styles.percent}>{goal.percent}%</Text>
        </View>
      ) : null}
    </View>
  );
}

function TrendPill({ trend }: { trend: TrendBadge }) {
  const look = TREND_LOOK[trend.tone];
  return (
    <View style={[styles.trend, { backgroundColor: look.bg }]} accessibilityRole="text" accessibilityLabel={trend.label}>
      <Text style={[styles.trendText, { color: look.fg }]}>{trend.label}</Text>
    </View>
  );
}

function StatRow({ stats }: { stats: readonly HeroStat[] }) {
  return (
    <View style={styles.stats}>
      {stats.map((stat, index) => (
        <Fragment key={stat.label}>
          {index > 0 ? <View style={styles.statRule} /> : null}
          <View style={styles.stat}>
            <View style={styles.statIcon}>
              <Ionicons name={STAT_ICONS[stat.icon]} size={16} color={colors.goldHero} />
            </View>
            <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
              {stat.value}
            </Text>
            <Text style={styles.statLabel} numberOfLines={2}>
              {stat.label}
            </Text>
          </View>
        </Fragment>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.charcoal,
    borderRadius: radii.xl,
    borderTopWidth: 3,
    borderTopColor: colors.goldHero,
    overflow: "hidden",
    ...shadows.elevated,
  },
  glow: { position: "absolute", top: 0, left: 0, right: 0, height: 10, backgroundColor: colors.heroGlow },
  content: { padding: spacing.md, gap: spacing.sm },
  eyebrow: { ...typography.eyebrow, color: colors.goldHighlight },
  title: { ...typography.title, color: colors.onCharcoal },
  setBy: { ...typography.caption, color: colors.onCharcoalMuted },
  head: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  headText: { flex: 1, minWidth: 0, gap: 2 },
  score: { alignItems: "flex-end", gap: spacing.xxs },
  scoreValue: { fontSize: 36, lineHeight: 40, fontWeight: "700", color: colors.onCharcoal, ...tabularNums },
  scoreUnit: { fontSize: 18, lineHeight: 24, fontWeight: "700", color: colors.goldHighlight },
  pill: { borderRadius: radii.pill, borderWidth: 1, paddingHorizontal: spacing.xs, paddingVertical: 3 },
  pillText: { ...typography.micro },
  trend: { alignSelf: "flex-start", maxWidth: "100%", borderRadius: radii.pill, paddingHorizontal: spacing.sm, paddingVertical: spacing.xxs },
  trendText: { ...typography.caption },
  goals: { backgroundColor: colors.charcoalRaised, borderRadius: radii.md, padding: spacing.sm, gap: spacing.sm },
  goal: { gap: spacing.xxs },
  goalRow: { flexDirection: "row", justifyContent: "space-between", gap: spacing.sm },
  goalLabel: { ...typography.body, color: colors.onCharcoal, flex: 1 },
  goalValue: { ...typography.bodyStrong, ...tabularNums, color: colors.onCharcoal, flexShrink: 1, textAlign: "right" },
  barRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  track: { flex: 1, height: 10, borderRadius: radii.pill, backgroundColor: colors.heroTrack, overflow: "hidden" },
  fill: { height: 10, borderRadius: radii.pill, backgroundColor: colors.goldHero },
  percent: { ...typography.micro, ...tabularNums, color: colors.goldHighlight, flexShrink: 0 },
  stats: { flexDirection: "row", alignItems: "stretch" },
  stat: { flex: 1, alignItems: "center", gap: spacing.xxs, paddingHorizontal: spacing.xxs },
  statRule: { width: 1, backgroundColor: colors.heroStripLine, marginVertical: spacing.xxs },
  statIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.charcoalRaised,
    borderWidth: 1,
    borderColor: colors.heroStripLine,
  },
  statValue: { ...typography.heading, ...tabularNums, color: colors.onCharcoal, textAlign: "center" },
  statLabel: { ...typography.micro, color: colors.onCharcoalMuted, textAlign: "center", minHeight: 28 },
  footnote: {
    ...typography.caption,
    color: colors.onCharcoalMuted,
    backgroundColor: colors.heroStrip,
    borderTopWidth: 1,
    borderTopColor: colors.heroStripLine,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
});
