import Ionicons from "@expo/vector-icons/Ionicons";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing, tabularNums, typography } from "../theme/tokens";

/** Compact "Step 1 of 2 · Location Access" pill with progress dots, shown at the top of each setup screen. */
export function StepIndicator({ step, total, label }: { step: number; total: number; label: string }) {
  return (
    <View style={styles.stepRow} accessibilityRole="header" accessibilityLabel={`Step ${step} of ${total}, ${label}`}>
      <View style={styles.dots}>
        {Array.from({ length: total }, (_, i) => (
          <View key={i} style={[styles.dot, i + 1 <= step && styles.dotActive, i + 1 === step && styles.dotCurrent]} />
        ))}
      </View>
      <Text style={styles.stepText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        Step {step} of {total} · {label}
      </Text>
    </View>
  );
}

/** Tinted gold icon circle + title + plain-English explanation. */
export function SetupHero({ icon, title, children }: { icon: keyof typeof Ionicons.glyphMap; title: string; children: ReactNode }) {
  return (
    <View style={styles.hero}>
      <View style={styles.iconCircle}>
        <Ionicons name={icon} size={30} color={colors.goldText} />
      </View>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.body}>{children}</Text>
    </View>
  );
}

/** Clean white elevated card (radius 18, 1px #E8EBF0). */
export function SetupCard({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={styles.card}>
      {title ? <Text style={styles.cardTitle}>{title}</Text> : null}
      {children}
    </View>
  );
}

/** Numbered instruction row (1, 2, 3) with generous whitespace; shows a green check once `done`. */
export function NumberedRow({ n, done = false, title, children }: { n: number; done?: boolean; title?: string; children?: ReactNode }) {
  return (
    <View style={styles.numberedRow}>
      <View style={[styles.badge, done && styles.badgeDone]}>
        {done ? <Ionicons name="checkmark" size={16} color={colors.status.success.fg} /> : <Text style={styles.badgeText}>{n}</Text>}
      </View>
      <View style={styles.rowText}>
        {title ? <Text style={styles.rowTitle}>{title}</Text> : null}
        {children}
      </View>
    </View>
  );
}

/** Settings breadcrumb such as App info › Battery › Unrestricted. */
export function SettingsPath({ segments }: { segments: readonly string[] }) {
  return (
    <View style={styles.path}>
      {segments.map((segment, i) => (
        <View key={`${segment}-${i}`} style={styles.segmentRow}>
          {i > 0 ? <Ionicons name="chevron-forward" size={14} color={colors.textMuted} /> : null}
          <Text style={[styles.segment, i === segments.length - 1 && styles.segmentFinal]}>{segment}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  stepRow: { flexDirection: "row", alignItems: "center", alignSelf: "center", gap: spacing.xs },
  dots: { flexDirection: "row", gap: spacing.xxs },
  dot: { width: 8, height: 8, borderRadius: radii.pill, backgroundColor: colors.borderInput },
  dotActive: { backgroundColor: colors.goldFocus },
  dotCurrent: { width: 20 },
  stepText: { ...typography.eyebrow, color: colors.goldText, flexShrink: 1 },
  hero: { alignItems: "center", gap: spacing.sm, paddingTop: spacing.sm },
  iconCircle: {
    width: 64,
    height: 64,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { ...typography.title, color: colors.text, textAlign: "center" },
  body: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.md,
    ...shadows.card,
  },
  cardTitle: { ...typography.heading, color: colors.text },
  numberedRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  badge: {
    width: 28,
    height: 28,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeDone: { backgroundColor: colors.status.success.bg, borderColor: colors.status.success.border },
  badgeText: { ...typography.label, ...tabularNums, color: colors.goldText },
  rowText: { flex: 1, gap: spacing.xxs, paddingTop: 3 },
  rowTitle: { ...typography.bodyStrong, color: colors.text },
  path: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.xxs },
  segmentRow: { flexDirection: "row", alignItems: "center", gap: spacing.xxs },
  segment: { ...typography.label, color: colors.textSecondary },
  segmentFinal: { color: colors.goldText },
});
