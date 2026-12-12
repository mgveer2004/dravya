import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { colors, fontScale, radii, sizes, spacing, touchTarget, typography } from "../theme/tokens";
import { SheetModal } from "./sheet-modal";

export type PickerOption = { id: string; label: string; sublabel?: string };

type Props = {
  label: string;
  placeholder: string;
  options: readonly PickerOption[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Adds a search box to the sheet (type-to-search). */
  searchable?: boolean;
  disabled?: boolean;
  error?: string | null;
  /** Shown in the sheet when no option is available (e.g. no Areas assigned). */
  emptyMessage?: string;
};

/** Input-styled select that opens a bottom sheet of options (optionally searchable). Single-choice. */
export function OptionPickerField({ label, placeholder, options, selectedId, onSelect, searchable = false, disabled = false, error, emptyMessage = "Nothing to choose from." }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const selected = options.find((option) => option.id === selectedId) ?? null;

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle === "" ? options : options.filter((option) => `${option.label} ${option.sublabel ?? ""}`.toLowerCase().includes(needle));
  }, [options, search]);

  const close = () => {
    setOpen(false);
    setSearch("");
  };

  return (
    <View style={styles.wrapper}>
      <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${selected?.label ?? "not selected"}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={[styles.field, disabled && styles.fieldDisabled, error ? styles.fieldError : null]}
      >
        <Text style={[styles.value, selected === null && styles.placeholder]} numberOfLines={1}>
          {selected?.label ?? placeholder}
        </Text>
        <Ionicons name="chevron-down" size={18} color={colors.textMuted} />
      </Pressable>
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}

      <SheetModal visible={open} title={label} onClose={close}>
        {searchable ? (
          <View style={styles.searchBox}>
            <Ionicons name="search-outline" size={18} color={colors.textMuted} />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Type to search"
              placeholderTextColor={colors.placeholder}
              selectionColor={colors.goldFocus}
              autoCorrect={false}
              accessibilityLabel={`Search ${label}`}
              style={styles.searchInput}
            />
          </View>
        ) : null}
        <ScrollView style={styles.list} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {visible.length === 0 ? <Text style={styles.empty}>{options.length === 0 ? emptyMessage : "No matches."}</Text> : null}
          {visible.map((option) => {
            const isSelected = option.id === selectedId;
            return (
              <Pressable
                key={option.id}
                accessibilityRole="radio"
                accessibilityState={{ selected: isSelected }}
                onPress={() => {
                  onSelect(option.id);
                  close();
                }}
                style={({ pressed }) => [styles.option, isSelected && styles.optionSelected, pressed && { opacity: 0.85 }]}
              >
                <View style={styles.optionText}>
                  <Text style={[styles.optionLabel, isSelected && styles.optionLabelSelected]} numberOfLines={2}>
                    {option.label}
                  </Text>
                  {option.sublabel ? (
                    <Text style={styles.optionSub} numberOfLines={1}>
                      {option.sublabel}
                    </Text>
                  ) : null}
                </View>
                {isSelected ? <Ionicons name="checkmark-circle" size={22} color={colors.goldText} /> : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </SheetModal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.xs },
  label: { ...typography.label, color: colors.textSecondary },
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    height: sizes.input,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  fieldDisabled: { backgroundColor: colors.surfaceMuted, borderColor: colors.borderDisabled },
  fieldError: { borderColor: colors.danger },
  value: { flex: 1, ...typography.body, color: colors.text },
  placeholder: { color: colors.placeholder },
  error: { ...typography.caption, color: colors.danger },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    height: 46,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  searchInput: { flex: 1, height: "100%", padding: 0, ...typography.body, color: colors.text },
  list: { maxHeight: 340, flexGrow: 0 },
  empty: { ...typography.body, color: colors.textSecondary, paddingVertical: spacing.md, textAlign: "center" },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: touchTarget.comfortable,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  optionSelected: { backgroundColor: colors.tabActivePill, borderColor: colors.goldBorder },
  optionText: { flex: 1, gap: 2 },
  optionLabel: { ...typography.bodyStrong, color: colors.text },
  optionLabelSelected: { color: colors.goldText },
  optionSub: { ...typography.caption, color: colors.textSecondary },
});
