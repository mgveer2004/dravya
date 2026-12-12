import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { PageScreen } from "../../../components/page-screen";
import { useMorningPrefetch } from "../../../home/use-home-data";
import { colors, radii, shadows, sizes, spacing, typography } from "../../../theme/tokens";

/** Product catalog from today's offline route bundle (active products only). */
export default function MrProducts() {
  const { result } = useMorningPrefetch();
  const products = useMemo(
    () => (result?.payload?.products ?? []).filter((p) => p.is_active).sort((a, b) => a.name.localeCompare(b.name)),
    [result],
  );

  return (
    <PageScreen title="Products" subtitle={products.length > 0 ? `${products.length} active ${products.length === 1 ? "product" : "products"}` : "Your catalog for field discussions"}>
      {products.length === 0 ? (
        <View style={styles.empty}>
          <View style={styles.iconCircle}>
            <Ionicons name="medkit-outline" size={20} color={colors.goldText} />
          </View>
          <Text style={styles.emptyTitle}>{result === null ? "Loading products…" : "No products downloaded yet"}</Text>
          <Text style={styles.emptyBody}>Products arrive with today&apos;s route bundle. Connect to the internet and refresh Home to download them.</Text>
        </View>
      ) : (
        <View style={styles.list}>
          {products.map((product) => (
            <View key={product.id} style={styles.card} accessible accessibilityLabel={`${product.name}, ${product.packaging}`}>
              <View style={styles.iconCircle}>
                <Ionicons name="medkit-outline" size={20} color={colors.goldText} />
              </View>
              <View style={styles.body}>
                <Text style={styles.name} numberOfLines={2}>
                  {product.name}
                </Text>
                <Text style={styles.packaging} numberOfLines={1}>
                  {product.packaging}
                </Text>
              </View>
            </View>
          ))}
        </View>
      )}
    </PageScreen>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.xs },
  card: { flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: 14, borderRadius: radii.row, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, ...shadows.card },
  iconCircle: { width: sizes.iconCircle, height: sizes.iconCircle, borderRadius: radii.pill, backgroundColor: colors.surfaceTint, alignItems: "center", justifyContent: "center" },
  body: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...typography.cardTitle, color: colors.text },
  packaging: { ...typography.caption, color: colors.textMuted },
  empty: { alignItems: "center", gap: spacing.xs, padding: spacing.lg, borderRadius: radii.xl, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  emptyTitle: { ...typography.heading, color: colors.text, textAlign: "center" },
  emptyBody: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
});
