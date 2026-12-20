import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { colors, fontScale, radii, shadows, spacing, touchTarget, typography } from "../../theme/tokens";

type AsmHomeSectionProps = {
  title: string;
  /** e.g. `View All →`, right of the title. */
  linkLabel?: string;
  onLink?: () => void;
  /** Controls beside the title (the Visits | POB toggle). */
  right?: ReactNode;
  children: ReactNode;
  cardStyle?: StyleProp<ViewStyle>;
};

/** Section title + white warm-hairline card, matching the MR Home cards over the porcelain canvas. */
export function AsmHomeSection({ title, linkLabel, onLink, right, children, cardStyle }: AsmHomeSectionProps) {
  return (
    <View style={styles.section}>
      <View style={styles.titleRow}>
        <Text style={styles.title} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
          {title}
        </Text>
        {right}
        {linkLabel && onLink ? (
          <Pressable accessibilityRole="link" accessibilityLabel={linkLabel.replace("→", "").trim()} onPress={onLink} hitSlop={8} style={styles.link}>
            <Text style={styles.linkText} maxFontSizeMultiplier={fontScale.header}>
              {linkLabel}
            </Text>
          </Pressable>
        ) : null}
      </View>
      <View style={[styles.card, cardStyle]}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.xs },
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs, minHeight: 32 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: "700", letterSpacing: -0.2, color: colors.text, flexShrink: 1 },
  link: { minHeight: touchTarget.min, justifyContent: "center" },
  linkText: { ...typography.label, color: colors.goldText },
  card: {
    padding: spacing.md,
    gap: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    ...shadows.card,
  },
});
