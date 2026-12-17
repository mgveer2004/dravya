import Ionicons from "@expo/vector-icons/Ionicons";
import type { Href } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AmbientScreenBackdrop } from "../../components/ambient-screen-backdrop";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { colors, getScreenPadding, radii, spacing, touchTarget, typography } from "../../theme/tokens";
import { QUALITY_FOOTER, filterCatalog, therapyCounts, type TherapyFilter } from "./catalog";
import { ProductCard } from "./product-card";
import { ProductsHeader } from "./products-header";
import { useProductCatalog } from "./use-product-catalog";

/** Keeps the last card and the footer clear of the floating tab bar. */
const BOTTOM_CLEARANCE = 96;

/** Read-only brand catalog for field conversations. No photo capture and no order entry. */
export function ProductsScreen() {
  const open = useGuardedNavigate();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  const { products, loading, refresh } = useProductCatalog();
  const [query, setQuery] = useState("");
  const [therapy, setTherapy] = useState<TherapyFilter>("All");
  const [refreshing, setRefreshing] = useState(false);
  const counts = useMemo(() => therapyCounts(products, query), [products, query]);
  const visible = useMemo(() => filterCatalog(products, query, therapy), [products, query, therapy]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  };

  const clearFilters = () => {
    setQuery("");
    setTherapy("All");
  };

  return (
    <AmbientScreenBackdrop>
      <SafeAreaView style={styles.flex} edges={["top", "left", "right"]}>
        <View style={{ paddingHorizontal: gutter }}>
          <ProductsHeader
            productCount={products.length}
            query={query}
            onQueryChange={setQuery}
            therapy={therapy}
            onTherapyChange={setTherapy}
            counts={counts}
          />
        </View>

        <FlatList
          style={styles.flex}
          data={visible}
          keyExtractor={(product) => product.id}
          renderItem={({ item }) => <ProductCard product={item} onPress={() => open(`/(mr)/product/${item.id}` as Href)} />}
          ItemSeparatorComponent={Separator}
          contentContainerStyle={[styles.listContent, { paddingHorizontal: gutter, paddingBottom: insets.bottom + BOTTOM_CLEARANCE }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} colors={[colors.goldText]} tintColor={colors.goldText} />}
          ListEmptyComponent={
            products.length === 0 ? (
              <View style={styles.empty}>
                <View style={styles.emptyIcon}>
                  <Ionicons name="medkit-outline" size={20} color={colors.goldText} />
                </View>
                <Text style={styles.emptyTitle}>{loading ? "Loading products…" : "No products downloaded yet"}</Text>
                <Text style={styles.emptyBody}>Products arrive with today&apos;s route bundle. Connect to the internet and refresh to download them.</Text>
              </View>
            ) : (
              <View style={styles.empty}>
                <Text style={styles.emptyTitle}>No brands match</Text>
                <Text style={styles.emptyBody}>Try another therapy, salt, or code.</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Clear filters" onPress={clearFilters} style={styles.clearFilters}>
                  <Text style={styles.clearFiltersText}>Clear filters</Text>
                </Pressable>
              </View>
            )
          }
          ListFooterComponent={
            products.length > 0 ? (
              <View style={styles.footer}>
                <Ionicons name="shield-checkmark-outline" size={16} color={colors.goldText} />
                <Text style={styles.footerText}>{QUALITY_FOOTER}</Text>
              </View>
            ) : undefined
          }
        />
      </SafeAreaView>
    </AmbientScreenBackdrop>
  );
}

const Separator = () => <View style={styles.separator} />;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  listContent: { paddingTop: spacing.xs, flexGrow: 1 },
  separator: { height: spacing.sm },
  empty: {
    alignItems: "center",
    gap: spacing.xs,
    padding: spacing.lg,
    borderRadius: radii.xl,
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  emptyIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldBadge,
  },
  emptyTitle: { ...typography.heading, color: colors.charcoal, textAlign: "center" },
  emptyBody: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  clearFilters: {
    marginTop: spacing.xxs,
    borderRadius: radii.pill,
    backgroundColor: colors.charcoal,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    minHeight: touchTarget.min,
    justifyContent: "center",
  },
  clearFiltersText: { ...typography.label, color: colors.goldHighlight },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    marginTop: spacing.md,
    padding: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  footerText: { ...typography.caption, color: colors.textSecondary, flex: 1 },
});
