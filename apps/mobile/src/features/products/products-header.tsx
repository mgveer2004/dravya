import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing, touchTarget, typography } from "../../theme/tokens";
import { activeBrandLabel, PRODUCTS_TITLE, THERAPY_FILTERS, type TherapyFilter } from "./catalog";

type ProductsHeaderProps = {
  productCount: number;
  query: string;
  onQueryChange: (next: string) => void;
  therapy: TherapyFilter;
  onTherapyChange: (next: TherapyFilter) => void;
  counts: Record<TherapyFilter, number>;
};

/**
 * Pinned above the brand list (same placement as the Directory header), so scrolling the catalog or focusing search
 * never carries the "Products" title out of view.
 */
export function ProductsHeader({ productCount, query, onQueryChange, therapy, onTherapyChange, counts }: ProductsHeaderProps) {
  return (
    <View style={styles.top}>
      <View style={styles.titleRow}>
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
          {PRODUCTS_TITLE}
        </Text>
        {productCount > 0 ? (
          <View style={styles.countPill}>
            <Text style={styles.countText} numberOfLines={1}>
              {activeBrandLabel(productCount)}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={styles.search}>
        <Ionicons name="search" size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={onQueryChange}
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
          <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onQueryChange("")} hitSlop={8} style={styles.clear}>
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
              onPress={() => onTherapyChange(filter)}
              style={[styles.chip, active && styles.chipActive]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {filter} · {counts[filter]}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  top: { gap: spacing.sm, paddingTop: spacing.xs, paddingBottom: spacing.xs },
  /** Wraps the pill under the title on narrow phones instead of truncating either. */
  titleRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: spacing.xs, rowGap: spacing.xxs, minHeight: 44 },
  title: { ...typography.display, color: colors.text },
  countPill: {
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
});
