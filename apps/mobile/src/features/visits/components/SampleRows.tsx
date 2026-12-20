import { SAMPLE_UNITS_MAX, type ProductCatalogItem } from "@dravya/shared";
import Ionicons from "@expo/vector-icons/Ionicons";
import { memo, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { colors, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { SampleDraft } from "../doctor-form-model";
import { ProductPickerModal } from "./ProductPickerModal";
import { FieldError, VISIT_CARD_BORDER, VISIT_MUTED_SLATE, VISIT_SELECTED_BG } from "./visit-form-ui";

export const SampleRows = memo(function SampleRows({
  products,
  rows,
  onChange,
  error,
}: {
  products: readonly ProductCatalogItem[];
  rows: readonly SampleDraft[];
  onChange: (rows: SampleDraft[]) => void;
  error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const byId = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);

  return (
    <View style={styles.box}>
      {rows.map((row) => {
        const product = byId.get(row.productId);
        const name = product?.name ?? "Product";
        const category = product?.category ?? "";
        return (
          <View key={row.productId} style={styles.row}>
            <View style={styles.left}>
              <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">
                {name}
              </Text>
              {category ? (
                <Text style={styles.category} numberOfLines={1} ellipsizeMode="tail">
                  {category}
                </Text>
              ) : null}
            </View>
            <View style={styles.right}>
              <View style={styles.stepper}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Decrease ${name} quantity`}
                  hitSlop={4}
                  onPress={() =>
                    onChange(
                      rows.map((candidate) =>
                        candidate.productId === row.productId ? { ...candidate, units: Math.max(1, candidate.units - 1) } : candidate,
                      ),
                    )
                  }
                  style={({ pressed }) => [styles.stepBtn, pressed && styles.pressed]}
                >
                  <Ionicons name="remove" size={16} color={colors.field.primary} />
                </Pressable>
                <Text style={styles.units}>{row.units}</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Increase ${name} quantity`}
                  hitSlop={4}
                  onPress={() =>
                    onChange(
                      rows.map((candidate) =>
                        candidate.productId === row.productId
                          ? { ...candidate, units: Math.min(SAMPLE_UNITS_MAX, candidate.units + 1) }
                          : candidate,
                      ),
                    )
                  }
                  style={({ pressed }) => [styles.stepBtn, pressed && styles.pressed]}
                >
                  <Ionicons name="add" size={16} color={colors.field.primary} />
                </Pressable>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${name}`}
                hitSlop={6}
                onPress={() => onChange(rows.filter((candidate) => candidate.productId !== row.productId))}
                style={({ pressed }) => [styles.removeBtn, pressed && styles.pressed]}
              >
                <Ionicons name="close" size={16} color={VISIT_MUTED_SLATE} />
              </Pressable>
            </View>
          </View>
        );
      })}
      <Button label="Add Sample" variant="tint" leadingIcon="add" onPress={() => setOpen(true)} />
      <ProductPickerModal
        visible={open}
        mode="single"
        title="Add Sample"
        products={products}
        excludeIds={rows.map((row) => row.productId)}
        onPick={(productId) => onChange([...rows, { productId, units: 1 }])}
        onClose={() => setOpen(false)}
      />
      {error ? <FieldError message={error} /> : null}
    </View>
  );
});

const styles = StyleSheet.create({
  box: { gap: spacing.xs },
  row: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: VISIT_CARD_BORDER,
    backgroundColor: "#FAFBF9",
  },
  left: { flex: 1, minWidth: 0, gap: 1 },
  name: { ...typography.bodyStrong, color: colors.text },
  category: { fontSize: 11, lineHeight: 14, fontWeight: "400", color: VISIT_MUTED_SLATE },
  right: { flexDirection: "row", alignItems: "center", gap: 4 },
  stepper: { flexDirection: "row", alignItems: "center", gap: 4 },
  stepBtn: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.field.primaryTintBorder,
    backgroundColor: VISIT_SELECTED_BG,
  },
  units: {
    ...typography.bodyStrong,
    ...tabularNums,
    color: colors.text,
    minWidth: 24,
    textAlign: "center",
  },
  removeBtn: {
    width: 34,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { opacity: 0.78 },
});
