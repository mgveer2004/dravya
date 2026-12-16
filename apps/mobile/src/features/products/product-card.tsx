import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../components/pressable-scale";
import { useSinglePress } from "../../hooks/use-single-press";
import { colors, radii, shadows, spacing, typography } from "../../theme/tokens";
import { navigationGate } from "../../utils/press-gate";
import { highlightTone, standoutHighlight, type CatalogView, type HighlightTone } from "./catalog";
import { PackVisual } from "./product-visual";

const TONE: Record<HighlightTone, { fg: string; bg: string; border: string }> = {
  emerald: { fg: colors.success, bg: colors.successTint, border: colors.status.success.border },
  gold: { fg: colors.goldText, bg: colors.goldBadge, border: colors.goldBorder },
  neutral: { fg: colors.textSecondary, bg: colors.surfaceMuted, border: colors.borderWarm },
};

export function ProductCard({ product, onPress }: { product: CatalogView; onPress: () => void }) {
  const open = useSinglePress(onPress, navigationGate);
  const highlight = standoutHighlight(product.highlights);
  const tone = highlight ? TONE[highlightTone(highlight)] : null;
  const therapy = product.therapyArea ?? product.category;

  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={[product.name, product.dosageForm, product.productCode].filter(Boolean).join(", ")}
      onPress={open}
      style={styles.card}
    >
      <PackVisual product={product} size={48} />
      <View style={styles.body}>
        <View style={styles.nameRow}>
          <Text style={styles.name} numberOfLines={2}>
            {product.name}
          </Text>
          {product.dosageForm ? (
            <View style={styles.dose}>
              <Text style={styles.doseText} numberOfLines={1}>
                {product.dosageForm}
              </Text>
            </View>
          ) : null}
        </View>
        {product.composition ? (
          <Text style={styles.composition} numberOfLines={2}>
            {product.composition}
          </Text>
        ) : null}
        <View style={styles.meta}>
          {therapy ? (
            <View style={styles.therapy}>
              <Text style={styles.therapyText} numberOfLines={1}>
                {therapy}
              </Text>
            </View>
          ) : null}
          {product.productCode ? <Text style={styles.code}>{product.productCode}</Text> : null}
          {highlight && tone ? (
            <View style={[styles.highlight, { backgroundColor: tone.bg, borderColor: tone.border }]}>
              <Text style={[styles.highlightText, { color: tone.fg }]} numberOfLines={1}>
                {highlight}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.chevronMuted} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingRight: spacing.sm,
    paddingLeft: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    borderLeftWidth: 3,
    borderLeftColor: colors.goldHero,
    ...shadows.card,
  },
  body: { flex: 1, minWidth: 0, gap: 4 },
  nameRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  name: { ...typography.cardTitle, color: colors.charcoal, flex: 1 },
  dose: {
    borderRadius: radii.pill,
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    maxWidth: 120,
  },
  doseText: { ...typography.micro, color: colors.goldText },
  composition: { ...typography.caption, color: colors.textSecondary },
  meta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  therapy: { borderRadius: radii.pill, backgroundColor: colors.surfaceTint, paddingHorizontal: spacing.xs, paddingVertical: 2 },
  therapyText: { ...typography.micro, color: colors.textSecondary },
  code: { ...typography.micro, color: colors.textMuted, letterSpacing: 0.4 },
  highlight: { borderRadius: radii.pill, borderWidth: 1, paddingHorizontal: spacing.xs, paddingVertical: 2 },
  highlightText: { ...typography.micro },
});
