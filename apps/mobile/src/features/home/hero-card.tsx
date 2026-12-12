import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { PressableScale } from "../../components/pressable-scale";
import { colors, fontScale, radii, shadows, sizes, spacing, typography } from "../../theme/tokens";
import type { HeroModel } from "./hero-model";

type HeroCardProps = {
  model: HeroModel;
  starting: boolean;
  downloading: boolean;
  onPress: () => void;
  onDownload: () => void;
};

/**
 * Solid uniform gold route card (no sheen or split line). While the first route read is in flight a calm skeleton holds the same footprint, so the
 * screen never flashes "not downloaded" and never jumps.
 */
export function HeroCard({ model, starting, downloading, onPress, onDownload }: HeroCardProps) {
  const [pressed, setPressed] = useState(false);
  if (model.kind === "LOADING") {
    return <View style={styles.skeleton} accessible accessibilityLabel="Loading today's route" accessibilityRole="progressbar" />;
  }

  if (model.kind === "DISABLED") {
    return (
      <View style={styles.disabled}>
        <Ionicons name="information-circle-outline" size={22} color={colors.textSecondary} />
        <View style={styles.disabledBody}>
          <Text style={styles.disabledText}>{model.message}</Text>
          {model.canDownload ? <Button label="Download Today's Route" variant="secondary" onPress={onDownload} loading={downloading} /> : null}
        </View>
      </View>
    );
  }

  return (
    <PressableScale
      accessibilityLabel={`${model.title}. ${model.subtitle}`}
      onPress={onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      disabled={starting}
      style={[styles.hero, pressed ? styles.heroPressed : null]}
    >
      <View style={styles.heroBody}>
        <View style={styles.titleRow}>
          {model.live ? <View style={styles.liveDot} /> : null}
          <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {model.title}
          </Text>
        </View>
        <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {model.subtitle}
        </Text>
      </View>
      <View style={styles.arrow}>
        {starting ? <ActivityIndicator color={colors.goldInk} /> : <Ionicons name="arrow-forward" size={20} color={colors.goldInk} />}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  skeleton: { height: sizes.heroMinHeight, borderRadius: radii.xl, backgroundColor: colors.skeleton },
  hero: {
    minHeight: sizes.heroMinHeight,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.screen,
    borderRadius: 20,
    backgroundColor: colors.goldHero,
    ...shadows.elevated,
  },
  heroPressed: { backgroundColor: colors.gold },
  heroBody: { flex: 1, minWidth: 0, gap: 2 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  liveDot: { width: 10, height: 10, borderRadius: radii.pill, backgroundColor: colors.medallionCrimson, borderWidth: 2, borderColor: colors.goldGlassPill },
  title: { ...typography.title, color: colors.goldInk, flexShrink: 1 },
  subtitle: { ...typography.body, color: colors.goldInk, opacity: 0.78 },
  arrow: { width: 40, height: 40, borderRadius: radii.pill, backgroundColor: colors.goldGlassPill, alignItems: "center", justifyContent: "center" },
  disabled: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
    minHeight: sizes.heroMinHeight,
    padding: spacing.screen,
    borderRadius: radii.xl,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.borderDisabled,
  },
  disabledBody: { flex: 1, gap: spacing.sm },
  disabledText: { ...typography.bodyStrong, color: colors.textSecondary },
});
