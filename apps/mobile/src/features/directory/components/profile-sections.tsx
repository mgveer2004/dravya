import Ionicons from "@expo/vector-icons/Ionicons";
import type { ChemistLinkTier, CustomerStatus } from "@dravya/shared";
import { StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { colors, fontScale, radii, sizes, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import type { FieldAction } from "../profile-edit";
import type { DetailsView, HeroPill, ProfileHero, StatTile } from "../profile-view";
import { ChemistCornerBadge, LinkTierTag } from "./entity-badges";
import { EntityIconBadge, type EntityKind } from "./entity-icons";
import { ProfileCard } from "./profile-chrome";
import { FieldActionControl, NotAdded, QuietNote } from "./profile-field-controls";

/* -------------------------------------------------------------------------- */
/* Hero                                                                       */
/* -------------------------------------------------------------------------- */

const PILL_TONE: Record<HeroPill["key"], { fg: string; bg: string; border: string }> = {
  front_door: { fg: colors.goldText, bg: colors.surfaceTint, border: colors.goldBorder },
  main_gate: { fg: colors.textSecondary, bg: colors.surfaceMuted, border: colors.border },
  dispensing: { fg: colors.goldText, bg: colors.tabActivePill, border: colors.goldBorder },
  independent: { fg: colors.textSecondary, bg: colors.surfaceMuted, border: colors.border },
  new: { fg: colors.medallionCrimson, bg: colors.chemistNewBg, border: colors.status.error.border },
  existing: colors.status.success,
};

function HeroPillView({ pill }: { pill: HeroPill }) {
  const tone = PILL_TONE[pill.key];
  return (
    <View style={[styles.heroPill, { backgroundColor: tone.bg, borderColor: tone.border }]}>
      <Text style={[styles.heroPillText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {pill.label}
      </Text>
    </View>
  );
}

/** Identity card: icon badge, name, qualification / owner line, facility, place + code, and each status pill once. */
export function ProfileHeroCard({ kind, hero }: { kind: EntityKind; hero: ProfileHero }) {
  return (
    <ProfileCard>
      <View style={styles.heroTop}>
        <EntityIconBadge kind={kind} size="lg" />
        <View style={styles.heroText}>
          <Text style={styles.heroName} numberOfLines={2} maxFontSizeMultiplier={fontScale.header}>
            {hero.name}
          </Text>
          {hero.subtitle ? (
            <Text style={styles.heroSub} numberOfLines={2}>
              {hero.subtitle}
            </Text>
          ) : null}
          {hero.facility ? (
            <Text style={styles.heroFacility} numberOfLines={1}>
              {hero.facility}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.heroMeta}>
        {hero.place ? (
          <View style={styles.heroPlace}>
            <Ionicons name="location-outline" size={14} color={colors.textMuted} />
            <Text style={styles.heroPlaceText} numberOfLines={1}>
              {hero.place}
            </Text>
          </View>
        ) : (
          <View style={styles.flex} />
        )}
        <Text style={styles.heroCode} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {hero.code}
        </Text>
      </View>
      <View style={styles.heroPills}>
        {hero.pills.map((pill) => (
          <HeroPillView key={pill.key} pill={pill} />
        ))}
      </View>
    </ProfileCard>
  );
}

/* -------------------------------------------------------------------------- */
/* Visit metrics                                                              */
/* -------------------------------------------------------------------------- */

/** One card, three columns (This Month, Career Total, Last Visited) split by hairlines; 22px tabular numbers. */
export function MetricsStrip({ tiles }: { tiles: readonly StatTile[] }) {
  return (
    <View style={styles.metrics}>
      {tiles.map((tile, index) => (
        <View key={tile.key} style={[styles.metric, index > 0 && styles.metricDivider]} accessible accessibilityLabel={`${tile.label}: ${tile.value}`}>
          <Text style={styles.metricValue} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={fontScale.kpi}>
            {tile.value}
          </Text>
          <Text style={styles.metricLabel} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {tile.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* Details grid                                                               */
/* -------------------------------------------------------------------------- */

type DetailsGridProps = {
  title: string;
  details: DetailsView;
  onAction: (action: FieldAction) => void;
  /** Quiet line under the grid, e.g. why editing is off for a Pending Sync row. */
  note?: string | null;
};

/**
 * Calm two-column grid of every fact (empty ones read `Not added`, with `+ Add` when the MR may fill them, a quiet
 * edit icon when filled and always editable), then the full-width, read-only address / landmark row.
 */
export function DetailsGridCard({ title, details, onAction, note }: DetailsGridProps) {
  return (
    <ProfileCard title={title}>
      <View style={styles.grid}>
        {details.cells.map((cell) => (
          <View key={cell.key} style={styles.cell}>
            <Text style={styles.cellLabel} numberOfLines={1}>
              {cell.label}
            </Text>
            <View style={styles.cellBody}>
              <View style={styles.cellValueWrap}>
                {cell.value ? (
                  <Text style={styles.cellValue} numberOfLines={2}>
                    {cell.value}
                  </Text>
                ) : (
                  <NotAdded />
                )}
              </View>
              {cell.action ? <FieldActionControl action={cell.action} label={cell.label} onPress={onAction} /> : null}
            </View>
          </View>
        ))}
      </View>
      <View style={[styles.address, styles.addressDivider]}>
        <Ionicons name="location-outline" size={16} color={colors.goldText} />
        <View style={styles.flex}>
          <Text style={styles.cellLabel}>Address / Landmark</Text>
          {details.address ? <Text style={styles.addressText}>{details.address}</Text> : <NotAdded />}
        </View>
      </View>
      {note ? <QuietNote text={note} /> : null}
    </ProfileCard>
  );
}

/* -------------------------------------------------------------------------- */
/* Linked entities                                                            */
/* -------------------------------------------------------------------------- */

type LinkedRowProps = {
  kind: EntityKind;
  title: string;
  subtitle: string | null;
  tier: ChemistLinkTier;
  distance: string | null;
  customerStatus?: CustomerStatus;
  label: string;
  onPress: () => void;
};

/** Tappable linked-entity row: icon, name, tier pill + distance (+ `N`/`E`), quiet subtitle, chevron. */
export function LinkedRow({ kind, title, subtitle, tier, distance, customerStatus, label, onPress }: LinkedRowProps) {
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.linked}>
      <EntityIconBadge kind={kind} size="md" />
      <View style={styles.linkedText}>
        <Text style={styles.linkedTitle} numberOfLines={1}>
          {title}
        </Text>
        <View style={styles.linkedMeta}>
          <LinkTierTag tier={tier} />
          {distance ? (
            <Text style={styles.distance} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {distance}
            </Text>
          ) : null}
          {customerStatus ? <ChemistCornerBadge status={customerStatus} /> : null}
        </View>
        {subtitle ? (
          <Text style={styles.linkedSub} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.chevronMuted} />
    </PressableScale>
  );
}

/** `+N more linked` / `Show less` toggle under the Primary row. */
export function ExpandToggle({ count, noun, expanded, onPress }: { count: number; noun: string; expanded: boolean; onPress: () => void }) {
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={expanded ? `Hide the other linked ${noun}s` : `Show ${count} more linked ${noun}${count === 1 ? "" : "s"}`}
      accessibilityState={{ expanded }}
      onPress={onPress}
      style={styles.toggle}
    >
      <Text style={styles.toggleText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {expanded ? "Show less" : `+${count} more linked ${noun}${count === 1 ? "" : "s"}`}
      </Text>
      <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={16} color={colors.goldText} />
    </PressableScale>
  );
}

/** Amber `Link Pending ASM Approval` row with the partner it is waiting on. */
export function LinkPendingPill({ partnerName, caption = "Link Pending ASM Approval" }: { partnerName: string; caption?: string }) {
  return (
    <View style={styles.pending} accessible accessibilityLabel={`${caption} with ${partnerName}`}>
      <Ionicons name="time-outline" size={16} color={colors.pendingAmber} />
      <View style={styles.flex}>
        <Text style={styles.pendingTitle} numberOfLines={1}>
          {partnerName}
        </Text>
        <Text style={styles.pendingSub}>{caption}</Text>
      </View>
    </View>
  );
}

/** `+ Link`: filled when the entity has nothing linked yet, quieter when adding another. */
export function LinkButton({ prominent, onPress, label }: { prominent: boolean; onPress: () => void; label: string }) {
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={{ top: 6, bottom: 6 }}
      style={[styles.link, prominent && styles.linkProminent]}
    >
      <Ionicons name="add" size={16} color={prominent ? colors.onAction : colors.goldText} />
      <Text style={[styles.linkText, prominent && styles.linkTextProminent]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        Link
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },

  heroTop: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  heroText: { flex: 1, gap: 2 },
  heroName: { ...typography.title, color: colors.text },
  heroSub: { fontSize: 13, lineHeight: 18, fontWeight: "500", color: colors.textSecondary },
  heroFacility: { fontSize: 13, lineHeight: 18, color: colors.text },
  heroMeta: { flexDirection: "row", alignItems: "center", gap: spacing.xs, paddingTop: spacing.xs, borderTopWidth: 1, borderTopColor: colors.hairlineCool },
  heroPlace: { flex: 1, flexDirection: "row", alignItems: "center", gap: 4 },
  heroPlaceText: { flexShrink: 1, ...typography.caption, color: colors.textSecondary },
  heroCode: { flexShrink: 0, maxWidth: "50%", fontSize: 11, lineHeight: 14, fontWeight: "600", letterSpacing: 0.4, color: colors.textMuted, ...tabularNums },
  heroPills: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  heroPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radii.pill, borderWidth: 1 },
  heroPillText: { ...typography.micro },

  metrics: {
    flexDirection: "row",
    paddingVertical: spacing.sm,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  metric: { flex: 1, alignItems: "center", gap: 2, paddingHorizontal: spacing.xs },
  metricDivider: { borderLeftWidth: 1, borderLeftColor: colors.hairlineCool },
  metricValue: { ...typography.kpi, color: colors.text },
  metricLabel: { fontSize: 11, lineHeight: 14, fontWeight: "500", color: colors.textMuted },

  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: spacing.sm },
  cell: { width: "50%", paddingRight: spacing.xs, gap: 2 },
  cellLabel: { fontSize: 11, lineHeight: 14, fontWeight: "500", color: colors.textMuted },
  cellBody: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: sizes.pill },
  cellValueWrap: { flexShrink: 1 },
  cellValue: { ...typography.bodyStrong, color: colors.text },
  address: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  addressDivider: { paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.hairlineCool },
  addressText: { ...typography.body, color: colors.text },

  linked: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: touchTarget.min + spacing.md,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.hairlineCool,
    backgroundColor: colors.surface,
  },
  linkedText: { flex: 1, gap: 3 },
  linkedTitle: { ...typography.bodyStrong, color: colors.text },
  linkedMeta: { flexDirection: "row", alignItems: "center", gap: 6 },
  distance: { ...typography.micro, color: colors.textSecondary, ...tabularNums },
  linkedSub: { ...typography.caption, color: colors.textMuted },

  toggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    minHeight: touchTarget.min,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceTint,
  },
  toggleText: { ...typography.label, color: colors.goldText, ...tabularNums },

  pending: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.status.warning.border,
    backgroundColor: colors.status.warning.bg,
  },
  pendingTitle: { ...typography.bodyStrong, color: colors.text },
  pendingSub: { ...typography.caption, color: colors.pendingAmber },

  link: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 36,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.surface,
  },
  linkProminent: { backgroundColor: colors.action, borderColor: colors.action },
  linkText: { ...typography.label, color: colors.goldText },
  linkTextProminent: { color: colors.onAction },
});
