import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter, type Href } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { PageScreen } from "../../components/page-screen";
import { colors, radii, shadows, spacing, touchTarget, typography } from "../../theme/tokens";
import {
  QUALITY_FOOTER,
  THERAPY_FILTERS,
  activeBrandLabel,
  filterCatalog,
  therapyCounts,
  type TherapyFilter,
} from "./catalog";
import { ProductCard } from "./product-card";
import { useProductCatalog } from "./use-product-catalog";

/** Read-only brand catalog for field conversations. No photo capture and no order entry. */
export function ProductsScreen() {
  const router = useRouter();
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
    <PageScreen title="Products" refreshing={refreshing} onRefresh={() => void onRefresh()}>
      {products.length > 0 ? (
        <View style={styles.countPill}>
          <Text style={styles.countText}>{activeBrandLabel(products.length)}</Text>
        </View>
      ) : null}

      <View style={styles.search}>
        <Ionicons name="search" size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search brand, salt, code, or indication"
          placeholderTextColor={colors.placeholder}
          style={styles.searchInput}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          accessibilityLabel="Search products"
          clearButtonMode="never"
        />
        {query.length > 0 ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setQuery("")} hitSlop={8} style={styles.clear}>
            <Ionicons name="close" size={18} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
        {THERAPY_FILTERS.map((filter) => {
          const active = filter === therapy;
          return (
            <Pressable
              key={filter}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${filter}, ${counts[filter]}`}
              onPress={() => setTherapy(filter)}
              style={[styles.chip, active && styles.chipActive]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {filter} · {counts[filter]}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {products.length === 0 ? (
        <View style={styles.empty}>
          <View style={styles.emptyIcon}>
            <Ionicons name="medkit-outline" size={20} color={colors.goldText} />
          </View>
          <Text style={styles.emptyTitle}>{loading ? "Loading products…" : "No products downloaded yet"}</Text>
          <Text style={styles.emptyBody}>Products arrive with today&apos;s route bundle. Connect to the internet and refresh to download them.</Text>
        </View>
      ) : visible.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>No brands match</Text>
          <Text style={styles.emptyBody}>Try another therapy, salt, or code.</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Clear filters" onPress={clearFilters} style={styles.clearFilters}>
            <Text style={styles.clearFiltersText}>Clear filters</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.list}>
          {visible.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              onPress={() => router.push(`/(mr)/product/${product.id}` as Href)}
            />
          ))}
        </View>
      )}

      {products.length > 0 ? (
        <View style={styles.footer}>
          <Ionicons name="shield-checkmark-outline" size={16} color={colors.goldText} />
          <Text style={styles.footerText}>{QUALITY_FOOTER}</Text>
        </View>
      ) : null}
    </PageScreen>
  );
}

const styles = StyleSheet.create({
  countPill: {
    alignSelf: "flex-start",
    marginTop: -spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  countText: { ...typography.micro, color: colors.goldText },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: touchTarget.comfortable,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    ...shadows.card,
  },
  searchInput: { flex: 1, minWidth: 0, ...typography.body, color: colors.text, paddingVertical: spacing.xs },
  clear: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  chips: { gap: spacing.xs, paddingRight: spacing.sm },
  chip: {
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  chipActive: { backgroundColor: colors.charcoal, borderColor: colors.charcoal },
  chipText: { ...typography.label, color: colors.textSecondary },
  chipTextActive: { color: colors.goldHighlight },
  list: { gap: spacing.sm },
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
    padding: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  footerText: { ...typography.caption, color: colors.textSecondary, flex: 1 },
});
