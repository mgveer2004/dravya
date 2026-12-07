import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { colors, radii, spacing, typography } from "../theme/tokens";

export function BrandHeader({ compact = false }: { compact?: boolean }) {
  return (
    <View style={[styles.header, compact && styles.headerCompact]} accessibilityRole="header">
      <View style={styles.mark}>
        <Text style={styles.markLetter}>D</Text>
      </View>
      <Text style={styles.wordmark}>DRAVYA</Text>
      <Text style={styles.subtitle}>Field Force CRM</Text>
    </View>
  );
}

/** Branded full-screen loading state used while the session hydrates. */
export function BrandSplash() {
  return (
    <View style={styles.splash} accessibilityLabel="Loading Dravya">
      <BrandHeader />
      <ActivityIndicator size="large" color={colors.brand} />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: "center", gap: spacing.xs, paddingVertical: spacing.xl },
  headerCompact: { paddingVertical: spacing.md },
  mark: {
    width: 64,
    height: 64,
    borderRadius: radii.lg,
    backgroundColor: colors.brand,
    alignItems: "center",
    justifyContent: "center",
  },
  markLetter: { ...typography.display, color: colors.onBrand },
  wordmark: { ...typography.display, color: colors.brand, letterSpacing: 6 },
  subtitle: { ...typography.bodyStrong, color: colors.textMuted },
  splash: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.background,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.lg,
  },
});
