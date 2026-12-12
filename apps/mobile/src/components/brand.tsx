import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { colors, spacing, typography } from "../theme/tokens";
import { AmbientGoldCanvas } from "./ambient-gold-canvas";
import { DravyaLogo } from "./dravya-logo";

export function BrandHeader({ compact = false }: { compact?: boolean }) {
  return (
    <View style={[styles.header, compact && styles.headerCompact]} accessibilityRole="header">
      <DravyaLogo size={compact ? 56 : 72} halo />
      <Text style={styles.wordmark}>DRAVYA HEALTHCARE</Text>
      <Text style={styles.subtitle}>SECURE FIELD PORTAL</Text>
    </View>
  );
}

/** Branded full-screen loading state used while the session hydrates. */
export function BrandSplash() {
  return (
    <AmbientGoldCanvas style={StyleSheet.absoluteFill}>
      <View style={styles.splash} accessibilityLabel="Loading Dravya">
        <BrandHeader />
        <ActivityIndicator size="large" color={colors.goldText} />
      </View>
    </AmbientGoldCanvas>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: "center", gap: spacing.xs, paddingVertical: spacing.xl },
  headerCompact: { paddingVertical: spacing.md },
  wordmark: { ...typography.title, color: colors.text, letterSpacing: 0.8, marginTop: spacing.xs },
  subtitle: { ...typography.eyebrow, color: colors.goldText },
  splash: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.lg,
  },
});
