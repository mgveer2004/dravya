import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { ProductCatalogItem } from "@dravya/shared";
import { colors, radii, spacing, touchTarget, typography } from "../../../theme/tokens";

const VISIBLE_CAP = 40;

/** Inline catalog picker. Stays inside the visit sheet so a second modal is never stacked on iOS. */
export function ProductSelectList({
  products,
  excludeIds,
  onPick,
}: {
  products: readonly ProductCatalogItem[];
  excludeIds: readonly string[];
  onPick: (productId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const excluded = useMemo(() => new Set(excludeIds), [excludeIds]);
  const available = useMemo(() => products.filter((product) => !excluded.has(product.id)), [products, excluded]);
  const needle = query.trim().toLocaleLowerCase();
  const matched = needle
    ? available.filter((product) => `${product.name} ${product.category}`.toLocaleLowerCase().includes(needle))
    : available;
  const visible = matched.slice(0, VISIBLE_CAP);

  if (products.length === 0) {
    return <Text style={styles.hint}>No products saved on this phone yet. Pull to refresh Home, then reopen this visit.</Text>;
  }
  if (available.length === 0) {
    return <Text style={styles.hint}>Every saved product is already on this list.</Text>;
  }

  return (
    <View style={styles.box}>
      {available.length > 8 ? (
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search products"
          placeholderTextColor={colors.placeholder}
          accessibilityLabel="Search products"
          autoCorrect={false}
          style={styles.search}
        />
      ) : null}
      {visible.map((product) => (
        <Pressable
          key={product.id}
          accessibilityRole="button"
          accessibilityLabel={`Add ${product.name}`}
          onPress={() => onPick(product.id)}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <View style={styles.text}>
            <Text style={styles.name}>{product.name}</Text>
            <Text style={styles.category}>{product.category}</Text>
          </View>
          <Text style={styles.add}>Add</Text>
        </Pressable>
      ))}
      {matched.length > visible.length ? <Text style={styles.hint}>Keep typing to narrow the list.</Text> : null}
      {matched.length === 0 ? <Text style={styles.hint}>No product matches that search.</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: spacing.xxs,
    padding: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.field.controlBorder,
    backgroundColor: colors.field.control,
  },
  search: {
    minHeight: touchTarget.min,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.sm,
    ...typography.body,
    color: colors.text,
  },
  row: {
    minHeight: touchTarget.min,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.sm,
  },
  pressed: { backgroundColor: colors.field.primaryTint },
  text: { flex: 1, minWidth: 0 },
  name: { ...typography.bodyStrong, color: colors.text },
  category: { ...typography.caption, color: colors.textMuted },
  add: { ...typography.label, color: colors.field.primary },
  hint: { ...typography.caption, color: colors.textMuted, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
});
