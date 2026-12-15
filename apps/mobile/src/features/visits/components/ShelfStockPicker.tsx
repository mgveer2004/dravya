import type { ProductCatalogItem, ShelfStockStatus } from "@dravya/shared";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Button } from "../../../components/button";
import { colors, fontScale, radii, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import type { ShelfDraft } from "../form-values";
import { ProductPickerModal } from "./ProductPickerModal";
import { SHELF_STATUS_OPTIONS } from "./visit-form-options";
import { FieldError, VISIT_CARD_BORDER, VISIT_MUTED_SLATE, VISIT_SELECTED_BG } from "./visit-form-ui";

function isQtyDisabled(status: ShelfStockStatus | null): boolean {
  return status === "OUT_OF_STOCK" || status === "NEVER_STOCKED";
}

/**
 * Shared clinic / counter stock rows: compact 2-line card per product (Line 1: name + remove;
 * Line 2: 4 equal status pills + 64px Qty input that clears & disables on Out / Never).
 */
export function ShelfStockPicker({
  products,
  rows,
  onChange,
  error,
}: {
  products: readonly ProductCatalogItem[];
  rows: readonly ShelfDraft[];
  onChange: (rows: ShelfDraft[]) => void;
  error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const byId = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);

  const patch = (productId: string, next: Partial<ShelfDraft>) => {
    onChange(rows.map((row) => (row.productId === productId ? { ...row, ...next } : row)));
  };

  return (
    <View style={styles.box}>
      {rows.map((row) => {
        const name = byId.get(row.productId)?.name ?? "Product";
        const qtyDisabled = isQtyDisabled(row.status);
        return (
          <View key={row.productId} style={styles.rowCard}>
            <View style={styles.nameRow}>
              <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">
                {name}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${name}`}
                hitSlop={6}
                onPress={() => onChange(rows.filter((candidate) => candidate.productId !== row.productId))}
                style={({ pressed }) => [styles.removeHit, pressed && styles.pressed]}
              >
                <Ionicons name="close" size={16} color={VISIT_MUTED_SLATE} />
              </Pressable>
            </View>
            <View style={styles.controlsRow}>
              <View style={styles.statusGroup} accessibilityRole="radiogroup" accessibilityLabel={`Stock status for ${name}`}>
                {SHELF_STATUS_OPTIONS.map((option) => {
                  const selected = row.status === option.value;
                  return (
                    <Pressable
                      key={option.value}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      accessibilityLabel={option.label}
                      onPress={() => {
                        const nextStatus: ShelfStockStatus = option.value;
                        patch(row.productId, isQtyDisabled(nextStatus) ? { status: nextStatus, qty: "" } : { status: nextStatus });
                      }}
                      style={({ pressed }) => [styles.statusPill, selected && styles.statusPillOn, pressed && styles.pressed]}
                    >
                      <Text
                        style={[styles.statusText, selected && styles.statusTextOn]}
                        maxFontSizeMultiplier={fontScale.header}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.78}
                      >
                        {option.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <TextInput
                value={qtyDisabled ? "" : row.qty}
                editable={!qtyDisabled}
                selectTextOnFocus={!qtyDisabled}
                onChangeText={(qty) => {
                  if (!qtyDisabled) patch(row.productId, { qty: qty.replace(/[^\d]/g, "").slice(0, 5) });
                }}
                keyboardType="number-pad"
                placeholder={qtyDisabled ? "—" : "Qty"}
                placeholderTextColor={qtyDisabled ? "#94A3B8" : colors.placeholder}
                accessibilityLabel={`Quantity for ${name}`}
                accessibilityState={{ disabled: qtyDisabled }}
                maxLength={5}
                style={[styles.qty, qtyDisabled && styles.qtyDisabled]}
              />
            </View>
          </View>
        );
      })}
      <Button label="Add Product" variant="tint" leadingIcon="add" onPress={() => setOpen(true)} />
      <ProductPickerModal
        visible={open}
        mode="single"
        title="Add Shelf Product"
        products={products}
        excludeIds={rows.map((row) => row.productId)}
        onPick={(productId) => onChange([...rows, { productId, status: null, qty: "" }])}
        onClose={() => setOpen(false)}
      />
      {error ? <FieldError message={error} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.xs },
  rowCard: {
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: VISIT_CARD_BORDER,
    backgroundColor: "#FAFBF9",
  },
  nameRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: 28 },
  name: { ...typography.bodyStrong, color: colors.text, flex: 1, minWidth: 0 },
  removeHit: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  controlsRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  statusGroup: { flex: 1, minWidth: 0, flexDirection: "row", gap: 4 },
  statusPill: {
    flex: 1,
    minWidth: 0,
    minHeight: touchTarget.min,
    paddingHorizontal: 2,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  statusPillOn: { backgroundColor: VISIT_SELECTED_BG, borderColor: colors.field.primary },
  statusText: { fontSize: 11.5, lineHeight: 15, fontWeight: "600", color: colors.textSecondary, textAlign: "center" },
  statusTextOn: { color: colors.field.primary },
  qty: {
    width: 64,
    minHeight: touchTarget.min,
    paddingHorizontal: 6,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
    ...typography.body,
    ...tabularNums,
    color: colors.text,
    textAlign: "center",
  },
  qtyDisabled: {
    backgroundColor: "#ECEFED",
    borderColor: "#DCE2DF",
    color: VISIT_MUTED_SLATE,
  },
  pressed: { opacity: 0.82 },
});
