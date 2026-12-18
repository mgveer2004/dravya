import Ionicons from "@expo/vector-icons/Ionicons";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing, tabularNums, typography, type StatusTone } from "../../../theme/tokens";
import type { EodTone } from "../eod-helpers";

const NEUTRAL: StatusTone = { fg: colors.textSecondary, bg: colors.surfaceMuted, border: colors.border };

export function toneColors(tone: EodTone): StatusTone {
  return tone === "neutral" ? NEUTRAL : colors.status[tone];
}

type EodCardProps = {
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
  /** Shown as a count pill beside the title (e.g. `Doctors Visited (6)`). */
  count?: number;
  children: ReactNode;
};

/** White content card with a gold icon badge and a section title. */
export function EodCard({ title, icon, count, children }: EodCardProps) {
  return (
    <View style={styles.card}>
      <View style={styles.titleRow}>
        <View style={styles.iconBadge}>
          <Ionicons name={icon} size={16} color={colors.goldText} />
        </View>
        <Text style={styles.title} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
          {count === undefined ? title : `${title} (${count})`}
        </Text>
      </View>
      {children}
    </View>
  );
}

export function ToneBadge({ label, tone }: { label: string; tone: EodTone }) {
  const t = toneColors(tone);
  return (
    <View style={[styles.badge, { backgroundColor: t.bg, borderColor: t.border }]}>
      <Text style={[styles.badgeText, { color: t.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
    </View>
  );
}

export function EmptyLine({ message }: { message: string }) {
  return <Text style={styles.empty}>{message}</Text>;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    padding: spacing.md,
    gap: spacing.sm,
    ...shadows.card,
  },
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  iconBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.goldBadge,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { ...typography.heading, ...tabularNums, color: colors.text, flex: 1, minWidth: 0 },
  badge: {
    alignSelf: "flex-start",
    flexShrink: 0,
    minHeight: 24,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    borderWidth: 1,
    justifyContent: "center",
  },
  badgeText: { ...typography.label },
  empty: { ...typography.body, color: colors.textMuted },
});
