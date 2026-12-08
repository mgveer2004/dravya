import Ionicons from "@expo/vector-icons/Ionicons";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { colors, radii, spacing, touchTarget, typography } from "../theme/tokens";

export type Tone = "neutral" | "brand" | "success" | "warning" | "danger" | "info" | "slate";

const TONES: Record<Tone, { bg: string; fg: string; border: string }> = {
  neutral: { bg: colors.surfaceMuted, fg: colors.text, border: colors.border },
  brand: { bg: colors.brandTint, fg: colors.brand, border: colors.brand },
  success: { bg: colors.successTint, fg: colors.success, border: colors.success },
  warning: { bg: colors.warningTint, fg: colors.warning, border: colors.warning },
  danger: { bg: colors.dangerTint, fg: colors.danger, border: colors.danger },
  info: { bg: colors.infoTint, fg: colors.info, border: colors.info },
  slate: { bg: "#E4E8E7", fg: colors.textMuted, border: colors.borderStrong },
};

/** Small high-contrast status label (text + colour, never colour alone). */
export function Badge({ label, tone = "neutral", icon }: { label: string; tone?: Tone; icon?: keyof typeof Ionicons.glyphMap }) {
  const t = TONES[tone];
  return (
    <View style={[styles.badge, { backgroundColor: t.bg, borderColor: t.border }]}>
      {icon ? <Ionicons name={icon} size={13} color={t.fg} /> : null}
      <Text style={[styles.badgeLabel, { color: t.fg }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function Card({ children, style, tone }: { children: ReactNode; style?: StyleProp<ViewStyle>; tone?: Tone }) {
  const t = tone ? TONES[tone] : null;
  return <View style={[styles.card, t && { backgroundColor: t.bg, borderColor: t.border }, style]}>{children}</View>;
}

export function SectionTitle({ children, right }: { children: string; right?: ReactNode }) {
  return (
    <View style={styles.sectionRow}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {children}
      </Text>
      {right}
    </View>
  );
}

export function ProgressBar({ progress, label }: { progress: number; label: string }) {
  const pct = Math.max(0, Math.min(1, progress));
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: Math.round(pct * 100) }}>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${pct * 100}%` }]} />
      </View>
    </View>
  );
}

export function StatCard({ label, value, caption, tone = "neutral" }: { label: string; value: string; caption?: string; tone?: Tone }) {
  const t = TONES[tone];
  return (
    <View
      style={[styles.stat, tone !== "neutral" && { backgroundColor: t.bg, borderColor: t.border }]}
      accessible
      accessibilityLabel={`${label}: ${value}${caption ? `. ${caption}` : ""}`}
    >
      <Text style={styles.statLabel} numberOfLines={2}>
        {label}
      </Text>
      <Text style={[styles.statValue, tone !== "neutral" && { color: t.fg }]} adjustsFontSizeToFit numberOfLines={1}>
        {value}
      </Text>
      {caption ? (
        <Text style={styles.statCaption} numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
    </View>
  );
}

/** Large touch card used by the quick-action grids (>= 56 dp tall). */
export function ActionTile({
  label,
  icon,
  onPress,
  disabled = false,
  badge,
  caption,
}: {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  disabled?: boolean;
  badge?: number;
  caption?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={badge ? `${label}, ${badge} unread` : label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, pressed && styles.tilePressed, disabled && styles.tileDisabled]}
    >
      <View style={styles.tileIconWrap}>
        <Ionicons name={icon} size={28} color={disabled ? colors.disabled : colors.brand} />
        {badge ? (
          <View style={styles.tileBadge}>
            <Text style={styles.tileBadgeText}>{badge > 99 ? "99+" : badge}</Text>
          </View>
        ) : null}
      </View>
      <Text style={[styles.tileLabel, disabled && { color: colors.disabled }]} numberOfLines={2}>
        {label}
      </Text>
      {caption ? (
        <Text style={styles.tileCaption} numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** Two-column grid helper: children are wrapped to 48% width so odd counts still align left. */
export function Grid({ children }: { children: ReactNode }) {
  return <View style={styles.grid}>{children}</View>;
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.xs,
    paddingVertical: 3,
  },
  badgeLabel: { ...typography.caption, fontWeight: "700" },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  sectionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 32 },
  sectionTitle: { ...typography.heading, color: colors.text },
  track: { height: 12, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted, borderWidth: 1, borderColor: colors.border, overflow: "hidden" },
  fill: { height: "100%", backgroundColor: colors.brand },
  stat: {
    flex: 1,
    minWidth: 0,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.sm,
    gap: spacing.xxs,
  },
  statLabel: { ...typography.caption, color: colors.textMuted },
  statValue: { ...typography.title, color: colors.text },
  statCaption: { ...typography.caption, color: colors.textMuted },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  tile: {
    width: "48.5%",
    flexGrow: 1,
    minHeight: touchTarget.comfortable + spacing.xl,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 2,
    borderColor: colors.brand,
    padding: spacing.md,
    gap: spacing.xs,
    justifyContent: "center",
  },
  tilePressed: { backgroundColor: colors.brandTint },
  tileDisabled: { borderColor: colors.border, backgroundColor: colors.surfaceMuted },
  tileIconWrap: { alignSelf: "flex-start" },
  tileBadge: {
    position: "absolute",
    top: -6,
    right: -14,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    backgroundColor: colors.danger,
    alignItems: "center",
    justifyContent: "center",
  },
  tileBadgeText: { color: colors.onBrand, fontSize: 12, fontWeight: "800" },
  tileLabel: { ...typography.bodyStrong, color: colors.text },
  tileCaption: { ...typography.caption, color: colors.textMuted },
});
