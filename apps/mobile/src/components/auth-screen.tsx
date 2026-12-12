import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { colors, fontScale, getScreenPadding, radii, shadows, spacing, typography } from "../theme/tokens";
import { AmbientGoldCanvas } from "./ambient-gold-canvas";
import { DravyaLogo } from "./dravya-logo";

/**
 * Scaffold for Login and the mandatory Change Password gate: ambient champagne canvas, keyboard avoidance, and a
 * scroll view (`keyboardShouldPersistTaps="handled"`) that centers the floating card when there is room and scrolls
 * when the keyboard or a small screen takes it away.
 */
export function AuthScreen({ children, footnote }: { children: ReactNode; footnote?: string }) {
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  return (
    <AmbientGoldCanvas>
      <SafeAreaView style={styles.flex} edges={["top", "bottom", "left", "right"]}>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : "height"}>
          <ScrollView
            contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {children}
            {footnote ? (
              <Text style={styles.footnote} maxFontSizeMultiplier={fontScale.header}>
                {footnote}
              </Text>
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </AmbientGoldCanvas>
  );
}

type AuthCardProps = {
  children: ReactNode;
  /** Burnished-gold uppercase eyebrow under the brand name. */
  eyebrow?: string;
  /** Replaces the default `DRAVYA HEALTHCARE` heading line (e.g. a screen title). */
  title?: string;
  subtitle?: string;
};

/** Floating pure-white card (radius 22, padding 24, hairline border, elevated shadow) headed by the Dravya medallion. */
export function AuthCard({ children, eyebrow = "SECURE FIELD PORTAL", title = "DRAVYA HEALTHCARE", subtitle }: AuthCardProps) {
  return (
    <View style={styles.card}>
      <View style={styles.header} accessibilityRole="header">
        <DravyaLogo size={68} halo />
        <Text style={styles.brand} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={fontScale.header}>
          {title}
        </Text>
        <Text style={styles.eyebrow} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {eyebrow}
        </Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      <View style={styles.body}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, justifyContent: "center", paddingVertical: spacing.lg, gap: spacing.md },
  card: {
    width: "100%",
    maxWidth: 440,
    alignSelf: "center",
    padding: spacing.lg,
    gap: spacing.lg,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.elevated,
  },
  header: { alignItems: "center", gap: spacing.xxs },
  brand: { ...typography.title, color: colors.text, letterSpacing: 0.8, marginTop: spacing.xs },
  eyebrow: { ...typography.eyebrow, color: colors.goldText },
  subtitle: { ...typography.body, color: colors.textSecondary, textAlign: "center", marginTop: spacing.xs },
  body: { gap: spacing.md },
  footnote: { ...typography.caption, color: colors.textMuted, textAlign: "center" },
});
