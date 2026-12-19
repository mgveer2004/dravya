import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { SegmentedControl } from "../../../components/segmented-control";
import { colors, radii, spacing, touchTarget, typography } from "../../../theme/tokens";
import { KIND_FILTER_LABEL, KIND_FILTERS, type KindFilter } from "../activity-logs-helpers";

type EntityFiltersProps = {
  kind: KindFilter;
  counts: Record<KindFilter, number>;
  onKind: (kind: KindFilter) => void;
  query: string;
  onQuery: (query: string) => void;
};

/** `All / Doctors / Chemists` with counts, and a compact name search with a clear button. */
export function EntityFilters({ kind, counts, onKind, query, onQuery }: EntityFiltersProps) {
  const options = KIND_FILTERS.map((value) => ({ value, label: KIND_FILTER_LABEL[value], sublabel: String(counts[value]) }));
  return (
    <View style={styles.wrap}>
      <SegmentedControl options={options} value={kind} onChange={onKind} />
      <View style={styles.search}>
        <Ionicons name="search-outline" size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={onQuery}
          placeholder="Search doctor or chemist name"
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.goldFocus}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          accessibilityLabel="Search by doctor or chemist name"
          style={styles.input}
        />
        {query !== "" ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onQuery("")} style={styles.clear}>
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.sm },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: 46,
    paddingLeft: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  input: { flex: 1, minWidth: 0, minHeight: 44, paddingVertical: 0, ...typography.body, color: colors.text },
  clear: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
});
