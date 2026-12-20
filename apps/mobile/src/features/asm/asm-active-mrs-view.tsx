import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Banner } from "../../components/banner";
import { Badge, type Tone } from "../../components/home-ui";
import { PageScreen } from "../../components/page-screen";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { colors, fontScale, radii, shadows, spacing, tabularNums, typography } from "../../theme/tokens";
import { buildActiveMrsGroups, withRouteTimes, type ActiveMrCard, type InactiveMrCard, type InactiveMrStatus } from "./asm-active-mrs";
import { useAsmHomeView } from "./use-asm-home-view";

type Filter = "ALL" | "ACTIVE" | "INACTIVE";

/** Keeps "Checked in 12 mins ago" honest while the screen stays open. */
const CLOCK_TICK_MS = 60_000;

const INACTIVE_TONE: Record<InactiveMrStatus, Tone> = { ENDED: "slate", NOT_STARTED: "neutral", UNKNOWN: "neutral" };

/** Who is on a route right now and who is not, from the cached ASM Home snapshot and territory (no request of its own). */
export function AsmActiveMrsView() {
  const open = useGuardedNavigate();
  const home = useAsmHomeView();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [filter, setFilter] = useState<Filter>("ALL");
  const pull = useUserRefresh(async () => {
    await home.refetch();
    setNowMs(Date.now());
  });

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const source = home.loaded?.data ?? null;
  const stale = home.view?.stale ?? false;
  const groups = useMemo(
    () => (source ? buildActiveMrsGroups(withRouteTimes(source), home.territory, { isStaleDay: stale, nowMs }) : null),
    [source, home.territory, stale, nowMs],
  );
  const openMr = (mrId: string) => open(`/(asm)/messages/${mrId}`);
  const total = groups ? groups.active.length + groups.inactive.length : 0;

  return (
    <PageScreen
      title="Active MRs"
      subtitle={groups ? `${groups.active.length} active · ${groups.inactive.length} inactive` : undefined}
      showBack
      backFallback="/(asm)/(tabs)"
      refreshing={pull.refreshing}
      onRefresh={() => void pull.refresh()}
    >
      {home.loaded?.fromCache || stale ? <Banner tone="info" message="Showing offline data — pull down to refresh live status." /> : null}
      {!groups ? (
        home.error ? (
          <Banner tone="warning" title="Couldn't load your team" message="Pull down to try again." />
        ) : (
          <ActivityIndicator style={styles.spinner} size="large" color={colors.goldText} />
        )
      ) : total === 0 ? (
        <Text style={styles.empty}>No MRs assigned to your team yet.</Text>
      ) : (
        <>
          <FilterPills
            value={filter}
            onChange={setFilter}
            options={[
              { value: "ALL", label: `All (${total})` },
              { value: "ACTIVE", label: `Active (${groups.active.length})` },
              { value: "INACTIVE", label: `Inactive (${groups.inactive.length})` },
            ]}
          />
          {filter !== "INACTIVE" ? (
            <Group title={filter === "ALL" ? `Active MRs (${groups.active.length})` : null} empty="No MRs are currently out on a route.">
              {groups.active.map((card) => (
                <ActiveCard key={card.mrId} card={card} onPress={() => openMr(card.mrId)} />
              ))}
            </Group>
          ) : null}
          {filter !== "ACTIVE" ? (
            <Group title={filter === "ALL" ? `Inactive MRs (${groups.inactive.length})` : null} empty="All MRs are currently active on the field.">
              {groups.inactive.map((card) => (
                <InactiveCard key={card.mrId} card={card} onPress={() => openMr(card.mrId)} />
              ))}
            </Group>
          ) : null}
          {home.view?.teamTruncated ? <Text style={styles.note}>Showing the first 100 MRs on your team.</Text> : null}
        </>
      )}
    </PageScreen>
  );
}

function FilterPills({ value, options, onChange }: { value: Filter; options: { value: Filter; label: string }[]; onChange: (next: Filter) => void }) {
  return (
    <View style={styles.pills} accessibilityRole="radiogroup">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={`Show ${option.label}`}
            onPress={() => onChange(option.value)}
            hitSlop={4}
            style={[styles.pill, selected && styles.pillActive]}
          >
            <Text style={[styles.pillText, selected && styles.pillTextActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Group({ title, empty, children }: { title: string | null; empty: string; children: ReactNode[] }) {
  return (
    <View style={styles.group}>
      {title ? (
        <Text style={styles.groupTitle} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
          {title}
        </Text>
      ) : null}
      {children.length === 0 ? <Text style={styles.empty}>{empty}</Text> : children}
    </View>
  );
}

const visitsLabel = (met: number, planned: number) => `${met} / ${planned} visits`;

function ActiveCard({ card, onPress }: { card: ActiveMrCard; onPress: () => void }) {
  const visits = card.planned > 0 ? visitsLabel(card.met, card.planned) : "No visits planned";
  return (
    <MrCard
      dotStyle={styles.dotLive}
      name={card.fullName}
      area={card.areaLabel}
      badge={<Badge label="On Route" tone="success" />}
      left={card.checkedInLabel}
      right={visits}
      accessibilityLabel={`${card.fullName}. ${card.areaLabel}. On Route. ${card.checkedInLabel}. ${visits}.`}
      onPress={onPress}
    />
  );
}

function InactiveCard({ card, onPress }: { card: InactiveMrCard; onPress: () => void }) {
  const visits = card.planned > 0 ? visitsLabel(card.met, card.planned) : null;
  return (
    <MrCard
      dotStyle={styles.dotIdle}
      name={card.fullName}
      area={card.areaLabel}
      badge={<Badge label={card.statusLabel} tone={INACTIVE_TONE[card.status]} />}
      left={card.lastActiveLabel}
      right={visits}
      accessibilityLabel={`${card.fullName}. ${card.areaLabel}. ${card.statusLabel}. ${card.lastActiveLabel}.${visits ? ` ${visits}.` : ""}`}
      onPress={onPress}
    />
  );
}

type MrCardProps = {
  dotStyle: StyleProp<ViewStyle>;
  name: string;
  area: string;
  badge: ReactNode;
  left: string;
  right: string | null;
  accessibilityLabel: string;
  onPress: () => void;
};

function MrCard({ dotStyle, name, area, badge, left, right, accessibilityLabel, onPress }: MrCardProps) {
  return (
    <PressableScale accessibilityLabel={accessibilityLabel} accessibilityHint="Opens your chat with this MR" onPress={onPress} style={styles.card}>
      <View style={styles.cardTop}>
        <View style={[styles.dot, dotStyle]} />
        <View style={styles.identity}>
          <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {name}
          </Text>
          <Text style={styles.area} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {area}
          </Text>
        </View>
        {badge}
      </View>
      <View style={styles.cardBottom}>
        <Text style={styles.meta} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {left}
        </Text>
        {right ? (
          <Text style={styles.visits} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
            {right}
          </Text>
        ) : null}
        <Ionicons name="chevron-forward" size={16} color={colors.chevronMuted} />
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  spinner: { marginVertical: spacing.xl },
  empty: { ...typography.body, color: colors.textMuted, paddingVertical: spacing.sm },
  note: { ...typography.caption, color: colors.textMuted },
  pills: { flexDirection: "row", gap: spacing.xs },
  pill: {
    flex: 1,
    minHeight: 40,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.sectionSheet,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  pillActive: { backgroundColor: colors.surface, borderColor: colors.goldBorder },
  pillText: { ...typography.label, color: colors.textSecondary },
  pillTextActive: { color: colors.goldText },
  group: { gap: spacing.xs },
  groupTitle: { fontSize: 17, lineHeight: 22, fontWeight: "700", letterSpacing: -0.2, color: colors.text },
  card: {
    padding: spacing.md,
    gap: spacing.xs,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    ...shadows.card,
  },
  cardTop: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  dot: { width: 10, height: 10, borderRadius: radii.pill },
  dotLive: { backgroundColor: colors.status.success.fg },
  dotIdle: { backgroundColor: colors.chevronMuted },
  identity: { flex: 1, minWidth: 0 },
  name: { ...typography.bodyStrong, color: colors.text },
  area: { ...typography.caption, color: colors.textSecondary },
  cardBottom: { flexDirection: "row", alignItems: "center", gap: spacing.xs, paddingLeft: 18 },
  meta: { ...typography.caption, color: colors.textSecondary, flex: 1 },
  visits: { ...typography.label, ...tabularNums, color: colors.text },
});
