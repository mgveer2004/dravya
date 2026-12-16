import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter, type Href } from "expo-router";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AmbientScreenBackdrop } from "../../components/ambient-screen-backdrop";
import { PressableScale } from "../../components/pressable-scale";
import { useSinglePress } from "../../hooks/use-single-press";
import { colors, fontScale, getScreenPadding, radii, shadows, spacing, touchTarget, typography } from "../../theme/tokens";
import { navigationGate } from "../../utils/press-gate";
import { highlightTone, usageSteps, type CatalogView, type HighlightTone } from "./catalog";
import { PackVisual } from "./product-visual";
import { useProductCatalog } from "./use-product-catalog";

const TONE: Record<HighlightTone, { fg: string; bg: string; border: string }> = {
  emerald: { fg: colors.trendUpFg, bg: colors.trendUpBg, border: colors.trendUpBg },
  gold: { fg: colors.goldHighlight, bg: colors.heroStrip, border: colors.goldBorder },
  neutral: { fg: colors.onCharcoal, bg: colors.heroStrip, border: colors.heroStripLine },
};

/** Read-only clinical reference. Pack photos render only when the admin portal has set imageUrl. */
export function ProductDetailScreen({ id }: { id: string }) {
  const router = useRouter();
  const { products, loading } = useProductCatalog();
  const product = products.find((item) => item.id === id) ?? null;
  const back = useSinglePress(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/(mr)/(tabs)/products" as Href);
  }, navigationGate);

  return (
    <AmbientScreenBackdrop>
      <SafeAreaView style={styles.flex} edges={["top", "left", "right"]}>
        <DetailTop onBack={back} />
        <DetailBody product={product} loading={loading} />
      </SafeAreaView>
    </AmbientScreenBackdrop>
  );
}

function DetailTop({ onBack }: { onBack: () => void }) {
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  return (
    <View style={[styles.topBar, { paddingHorizontal: gutter }]}>
      <PressableScale accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={styles.back}>
        <Ionicons name="arrow-back" size={24} color={colors.text} />
      </PressableScale>
      <Text style={styles.topTitle} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
        Product
      </Text>
    </View>
  );
}

function DetailBody({ product, loading }: { product: CatalogView | null; loading: boolean }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);

  if (!product) {
    return (
      <View style={[styles.missing, { paddingHorizontal: gutter }]}>
        <Text style={styles.missingTitle}>{loading ? "Loading product…" : "This brand is not on this phone"}</Text>
        <Text style={styles.missingBody}>Refresh Products after you are back online.</Text>
      </View>
    );
  }

  const therapy = product.therapyArea ?? product.category;
  const meta = [therapy, product.productCode].filter(Boolean).join(" · ");
  const steps = product.usageDirections ? usageSteps(product.usageDirections) : [];

  return (
    <ScrollView
      contentContainerStyle={[styles.content, { paddingHorizontal: gutter, paddingBottom: insets.bottom + spacing.xl }]}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.hero}>
        <View pointerEvents="none" style={styles.glow} />
        <View style={styles.heroBody}>
          <View style={styles.metaRow}>
            {meta ? <Text style={styles.eyebrow}>{meta}</Text> : <View />}
            {product.dosageForm ? (
              <View style={styles.dose}>
                <Text style={styles.doseText}>{product.dosageForm}</Text>
              </View>
            ) : null}
          </View>
          <View style={styles.heroMain}>
            <View style={styles.heroText}>
              <Text style={styles.brand} maxFontSizeMultiplier={fontScale.header}>
                {product.name}
              </Text>
              {product.tagline ? <Text style={styles.tagline}>{product.tagline}</Text> : null}
            </View>
            {product.imageUrl ? <PackVisual product={product} size={64} /> : null}
          </View>
          {product.highlights.length > 0 ? (
            <View style={styles.pills}>
              {product.highlights.map((label) => {
                const tone = TONE[highlightTone(label)];
                return (
                  <View key={label} style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.border }]}>
                    <Text style={[styles.pillText, { color: tone.fg }]}>{label}</Text>
                  </View>
                );
              })}
            </View>
          ) : null}
        </View>
      </View>

      {product.composition ? (
        <View style={styles.composition}>
          <View style={styles.sectionIcon}>
            <Ionicons name="flask-outline" size={18} color={colors.goldText} />
          </View>
          <View style={styles.sectionCopy}>
            <Text style={styles.sectionLabel}>Composition</Text>
            <Text style={styles.compositionText}>{product.composition}</Text>
          </View>
        </View>
      ) : null}

      {product.indications.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.sectionLabel}>Indications</Text>
          <View style={styles.bullets}>
            {product.indications.map((line) => (
              <View key={line} style={styles.bulletRow}>
                <View style={styles.bullet} />
                <Text style={styles.bulletText}>{line}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {product.specialtyPitches.map((pitch) => (
        <View key={`${pitch.specialty}-${pitch.title}`} style={styles.card}>
          <Text style={styles.pitchTitle}>
            {pitch.specialty} · {pitch.title}
          </Text>
          <View style={styles.bullets}>
            {pitch.points.map((point) => (
              <View key={point} style={styles.bulletRow}>
                <View style={styles.bullet} />
                <Text style={styles.bulletText}>{point}</Text>
              </View>
            ))}
          </View>
        </View>
      ))}

      {steps.length > 0 ? (
        <View style={styles.usage}>
          <Text style={styles.sectionLabel}>Direction for Use</Text>
          {steps.map((step) => (
            <Text key={step} style={styles.usageStep}>
              {step}
            </Text>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  topBar: { flexDirection: "row", alignItems: "center", minHeight: touchTarget.min, gap: spacing.xxs },
  back: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  topTitle: { ...typography.heading, color: colors.text },
  content: { paddingTop: spacing.xs, gap: spacing.md },
  hero: {
    backgroundColor: colors.charcoal,
    borderRadius: radii.xl,
    borderTopWidth: 3,
    borderTopColor: colors.goldHero,
    overflow: "hidden",
    ...shadows.elevated,
  },
  glow: { position: "absolute", top: 0, left: 0, right: 0, height: 10, backgroundColor: colors.heroGlow },
  heroBody: { padding: spacing.md, gap: spacing.sm, zIndex: 1 },
  metaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  eyebrow: { ...typography.eyebrow, color: colors.goldHighlight, flex: 1 },
  dose: {
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    paddingHorizontal: spacing.xs,
    paddingVertical: 3,
    maxWidth: 140,
  },
  doseText: { ...typography.micro, color: colors.goldHighlight },
  heroMain: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  heroText: { flex: 1, minWidth: 0, gap: spacing.xxs },
  brand: { ...typography.title, color: colors.onCharcoal },
  tagline: { ...typography.body, color: colors.onCharcoalMuted },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  pill: { borderRadius: radii.pill, borderWidth: 1, paddingHorizontal: spacing.xs, paddingVertical: 4 },
  pillText: { ...typography.micro },
  composition: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  sectionIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldBadge,
  },
  sectionCopy: { flex: 1, minWidth: 0, gap: spacing.xxs },
  sectionLabel: { ...typography.label, color: colors.goldText },
  compositionText: { ...typography.bodyStrong, color: colors.charcoal },
  card: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    ...shadows.card,
  },
  pitchTitle: { ...typography.cardTitle, color: colors.charcoal },
  bullets: { gap: spacing.sm },
  bulletRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  bullet: { width: 7, height: 7, borderRadius: 4, marginTop: 7, backgroundColor: colors.goldHero },
  bulletText: { ...typography.body, lineHeight: 22, color: colors.text, flex: 1 },
  usage: {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.warningTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  usageStep: { ...typography.body, lineHeight: 22, color: colors.charcoal },
  missing: { paddingTop: spacing.xl, gap: spacing.xs },
  missingTitle: { ...typography.heading, color: colors.charcoal },
  missingBody: { ...typography.body, color: colors.textSecondary },
});
