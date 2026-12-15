import type { ProductCatalogItem } from "@dravya/shared";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../../../components/button";
import { colors, fontScale, getScreenPadding, radii, shadows, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";

const CANVAS_BORDER = "#E5EAE7";
const SELECTED_BG = "#EEF7F2";
const MUTED_SLATE = "#64748B";

type BaseProps = {
  visible: boolean;
  title: string;
  products: readonly ProductCatalogItem[];
  onClose: () => void;
};

type MultiProps = BaseProps & {
  mode: "multi";
  selectedIds: readonly string[];
  max: number;
  onChange: (ids: string[]) => void;
};

type SingleProps = BaseProps & {
  mode: "single";
  excludeIds: readonly string[];
  onPick: (productId: string) => void;
};

export type ProductPickerModalProps = MultiProps | SingleProps;

/**
 * Lightweight bottom-sheet searchable product picker shared by Products Detailed (multi-select up to 3),
 * Add Sample (single-pick excluding added rows), and Shelf Stock Add Product (single-pick excluding added rows).
 */
export function ProductPickerModal(props: ProductPickerModalProps) {
  const { visible, title, products, onClose } = props;
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [query, setQuery] = useState("");

  const isMulti = props.mode === "multi";
  const selectedIds = isMulti ? props.selectedIds : undefined;
  const excludeIds = isMulti ? undefined : props.excludeIds;

  const selectedSet = useMemo(() => new Set(selectedIds ?? []), [selectedIds]);
  const excludedSet = useMemo(() => new Set(excludeIds ?? []), [excludeIds]);

  const available = useMemo(
    () => (isMulti ? products : products.filter((product) => !excludedSet.has(product.id))),
    [isMulti, products, excludedSet],
  );

  const needle = query.trim().toLocaleLowerCase();
  const matched = useMemo(
    () =>
      needle
        ? available.filter((product) => `${product.name} ${product.category}`.toLocaleLowerCase().includes(needle))
        : available,
    [available, needle],
  );

  const handleClose = () => {
    setQuery("");
    onClose();
  };

  const full = isMulti && props.selectedIds.length >= props.max;
  const counterLabel = isMulti ? `${props.selectedIds.length} / ${props.max} selected` : `${available.length} available`;
  const listMaxHeight = Math.max(220, Math.round(height * 0.48));
  const gutter = getScreenPadding(width);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleClose} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.scrim} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <Pressable style={styles.fill} onPress={handleClose} accessibilityRole="button" accessibilityLabel={`Close ${title}`} />
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
          <View style={styles.grabber} />
          <View style={[styles.headerRow, { paddingHorizontal: gutter }]}>
            <Text style={styles.title} numberOfLines={1} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
              {title}
            </Text>
            <View style={[styles.counterPill, isMulti && full && styles.counterPillFull]}>
              <Text style={[styles.counterText, isMulti && full && styles.counterTextFull]} maxFontSizeMultiplier={fontScale.header}>
                {counterLabel}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Close ${title}`}
              onPress={handleClose}
              style={styles.closeHit}
            >
              <Ionicons name="close" size={20} color={colors.textSecondary} />
            </Pressable>
          </View>

          <View style={[styles.searchWrap, { paddingHorizontal: gutter }]}>
            <View style={styles.searchBox}>
              <Ionicons name="search-outline" size={18} color={MUTED_SLATE} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Search products..."
                placeholderTextColor={colors.placeholder}
                selectionColor={colors.field.primary}
                accessibilityLabel="Search products"
                autoCorrect={false}
                returnKeyType="search"
                style={styles.searchInput}
              />
              {query.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Clear search"
                  onPress={() => setQuery("")}
                  style={styles.clearHit}
                >
                  <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                </Pressable>
              ) : null}
            </View>
          </View>

          <ScrollView
            style={[styles.list, { maxHeight: listMaxHeight }]}
            contentContainerStyle={[styles.listContent, { paddingHorizontal: gutter }]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {products.length === 0 ? (
              <Text style={styles.empty}>No products saved on this phone yet. Pull to refresh Home, then reopen this visit.</Text>
            ) : available.length === 0 ? (
              <Text style={styles.empty}>Every saved product is already on this list.</Text>
            ) : matched.length === 0 ? (
              <Text style={styles.empty}>No product matches &ldquo;{query.trim()}&rdquo;.</Text>
            ) : (
              matched.map((product) => {
                if (props.mode === "multi") {
                  const checked = selectedSet.has(product.id);
                  const disabled = full && !checked;
                  return (
                    <Pressable
                      key={product.id}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked, disabled }}
                      accessibilityLabel={`${product.name}, ${product.category}`}
                      disabled={disabled}
                      onPress={() =>
                        props.onChange(
                          checked ? props.selectedIds.filter((id) => id !== product.id) : [...props.selectedIds, product.id],
                        )
                      }
                      style={({ pressed }) => [
                        styles.row,
                        checked && styles.rowSelected,
                        disabled && styles.rowDisabled,
                        pressed && !disabled && styles.rowPressed,
                      ]}
                    >
                      <View style={styles.rowText}>
                        <Text style={[styles.rowName, checked && styles.rowNameSelected]} numberOfLines={1}>
                          {product.name}
                        </Text>
                        {product.category ? (
                          <Text style={styles.rowCategory} numberOfLines={1}>
                            {product.category}
                          </Text>
                        ) : null}
                      </View>
                      <View style={[styles.checkbox, checked && styles.checkboxOn]}>
                        {checked ? <Ionicons name="checkmark" size={14} color={colors.field.onPrimary} /> : null}
                      </View>
                    </Pressable>
                  );
                }

                return (
                  <Pressable
                    key={product.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Add ${product.name}`}
                    onPress={() => {
                      props.onPick(product.id);
                      handleClose();
                    }}
                    style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  >
                    <View style={styles.rowText}>
                      <Text style={styles.rowName} numberOfLines={1}>
                        {product.name}
                      </Text>
                      {product.category ? (
                        <Text style={styles.rowCategory} numberOfLines={1}>
                          {product.category}
                        </Text>
                      ) : null}
                    </View>
                    <View style={styles.addBadge}>
                      <Ionicons name="add" size={16} color={colors.field.primary} />
                      <Text style={styles.addText}>Add</Text>
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>

          <View style={[styles.footer, { paddingHorizontal: gutter }]}>
            <Button label={isMulti ? "Done" : "Close"} variant={isMulti ? "field" : "tint"} onPress={handleClose} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/**
 * Searchable multi-select dropdown trigger + compact removable emerald chips for `Products Detailed (Max 3)`.
 */
export function ProductMultiSelectField({
  label,
  products,
  selectedIds,
  max,
  onChange,
  helper,
  error,
}: {
  label: string;
  products: readonly ProductCatalogItem[];
  selectedIds: readonly string[];
  max: number;
  onChange: (ids: string[]) => void;
  helper?: string;
  error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const byId = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);
  const count = selectedIds.length;
  const triggerText = count === 0 ? `Select up to ${max} products` : `${count} / ${max} selected`;

  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
      {products.length === 0 ? (
        <Text style={styles.helper}>No products saved on this phone yet. Pull to refresh Home, then reopen this visit.</Text>
      ) : (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${triggerText}`}
            onPress={() => setOpen(true)}
            style={({ pressed }) => [
              styles.trigger,
              count > 0 && styles.triggerFilled,
              error ? styles.triggerError : null,
              pressed && styles.triggerPressed,
            ]}
          >
            <Text style={[styles.triggerText, count === 0 && styles.triggerPlaceholder]} numberOfLines={1}>
              {triggerText}
            </Text>
            <Ionicons name="chevron-down" size={18} color={count > 0 ? colors.field.primary : MUTED_SLATE} />
          </Pressable>

          {count > 0 ? (
            <View style={styles.chipsWrap}>
              {selectedIds.map((id) => {
                const name = byId.get(id)?.name ?? "Product";
                return (
                  <Pressable
                    key={id}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${name}`}
                    hitSlop={4}
                    onPress={() => onChange(selectedIds.filter((candidate) => candidate !== id))}
                    style={({ pressed }) => [styles.selectedChip, pressed && styles.triggerPressed]}
                  >
                    <Text style={styles.selectedChipText} numberOfLines={1}>
                      {name}
                    </Text>
                    <Ionicons name="close" size={15} color={colors.field.primary} />
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          <ProductPickerModal
            visible={open}
            mode="multi"
            title="Products Detailed"
            products={products}
            selectedIds={selectedIds}
            max={max}
            onChange={onChange}
            onClose={() => setOpen(false)}
          />
        </>
      )}
      {helper && !error ? <Text style={styles.helper}>{helper}</Text> : null}
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: colors.scrim, justifyContent: "flex-end" },
  fill: { flex: 1, minHeight: 40 },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: colors.borderModal,
    paddingTop: spacing.xs,
    maxHeight: "86%",
    flexShrink: 1,
    ...shadows.modal,
  },
  grabber: {
    alignSelf: "center",
    width: 40,
    height: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.borderInput,
    marginBottom: spacing.xs,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: touchTarget.min,
  },
  title: { ...typography.heading, color: colors.text, flex: 1, minWidth: 0 },
  counterPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
    backgroundColor: SELECTED_BG,
    borderWidth: 1,
    borderColor: colors.field.primaryTintBorder,
  },
  counterPillFull: {
    backgroundColor: colors.field.primary,
    borderColor: colors.field.primary,
  },
  counterText: { ...typography.micro, ...tabularNums, color: colors.field.primary },
  counterTextFull: { color: colors.field.onPrimary },
  closeHit: {
    width: touchTarget.min,
    height: touchTarget.min,
    marginRight: -spacing.xs,
    alignItems: "center",
    justifyContent: "center",
  },
  searchWrap: {
    paddingTop: spacing.xs,
    paddingBottom: spacing.sm,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: 44,
    paddingLeft: spacing.sm,
    paddingRight: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: "#F8FAF9",
  },
  searchInput: {
    flex: 1,
    minHeight: 42,
    paddingVertical: 0,
    ...typography.body,
    color: colors.text,
  },
  clearHit: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  list: { flexGrow: 0, flexShrink: 1 },
  listContent: { gap: 6, paddingBottom: spacing.sm },
  empty: { ...typography.body, color: MUTED_SLATE, textAlign: "center", paddingVertical: spacing.lg },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: CANVAS_BORDER,
    backgroundColor: colors.surface,
  },
  rowSelected: {
    backgroundColor: SELECTED_BG,
    borderColor: colors.field.primary,
  },
  rowDisabled: { opacity: 0.42 },
  rowPressed: { opacity: 0.85 },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowName: { ...typography.bodyStrong, color: colors.text },
  rowNameSelected: { color: colors.field.primary },
  rowCategory: { fontSize: 12, lineHeight: 16, fontWeight: "400", color: MUTED_SLATE },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: "#CBD5E1",
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxOn: {
    backgroundColor: colors.field.primary,
    borderColor: colors.field.primary,
  },
  addBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.pill,
    backgroundColor: SELECTED_BG,
    borderWidth: 1,
    borderColor: colors.field.primaryTintBorder,
  },
  addText: { ...typography.label, color: colors.field.primary },
  footer: {
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: CANVAS_BORDER,
    backgroundColor: colors.surface,
  },

  /* Trigger + selected chips */
  field: { gap: spacing.xs },
  fieldLabel: { ...typography.label, color: colors.textSecondary },
  trigger: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: "#FAFBF9",
  },
  triggerFilled: {
    borderColor: colors.field.primaryTintBorder,
    backgroundColor: colors.surface,
  },
  triggerError: { borderColor: colors.status.error.fg },
  triggerPressed: { opacity: 0.86 },
  triggerText: { flex: 1, ...typography.bodyStrong, color: colors.field.primary },
  triggerPlaceholder: { ...typography.body, color: colors.placeholder, fontWeight: "400" },
  chipsWrap: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs, marginTop: 2 },
  selectedChip: {
    minHeight: 38,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 6,
    borderRadius: radii.pill,
    backgroundColor: SELECTED_BG,
    borderWidth: 1,
    borderColor: colors.field.primaryTintBorder,
  },
  selectedChipText: { ...typography.label, color: colors.field.primary, flexShrink: 1 },
  helper: { ...typography.caption, color: MUTED_SLATE },
  error: { ...typography.caption, color: colors.status.error.fg },
});
