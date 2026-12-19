import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import { KIND_FILTER_LABEL, KIND_FILTERS, type KindFilter } from "../activity-logs-helpers";

type EntityFiltersProps = {
  kind: KindFilter;
  counts: Record<KindFilter, number>;
  onKind: (kind: KindFilter) => void;
  query: string;
  onQuery: (query: string) => void;
};

const SEGMENT_HEIGHT = 36;
const TRACK_PADDING = 3;
/** Grows each segment's hit area to the 44dp minimum without a taller visual pill. */
const SEGMENT_SLOP = (touchTarget.min - SEGMENT_HEIGHT) / 2;

/** One slim `All 22 · Doctors 15 · Chemists 7` track, then a compact name search with a clear button. */
export function EntityFilters({ kind, counts, onKind, query, onQuery }: EntityFiltersProps) {
  return (
    <View style={styles.wrap}>
      <View style={styles.track} accessibilityRole="radiogroup">
        {KIND_FILTERS.map((value) => {
          const selected = value === kind;
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={`${KIND_FILTER_LABEL[value]}, ${counts[value]}`}
              onPress={() => onKind(value)}
              hitSlop={{ top: SEGMENT_SLOP, bottom: SEGMENT_SLOP }}
              style={[styles.segment, selected && styles.segmentActive]}
            >
              <Text style={[styles.label, selected && styles.labelActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {KIND_FILTER_LABEL[value]}
              </Text>
              <Text style={[styles.count, selected && styles.countActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {counts[value]}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.search}>
        <Ionicons name="search-outline" size={17} color={colors.textMuted} />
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
  wrap: { gap: spacing.xs },
  track: {
    flexDirection: "row",
    gap: TRACK_PADDING,
    padding: TRACK_PADDING,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  segment: {
    flex: 1,
    minWidth: 0,
    height: SEGMENT_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: "transparent",
  },
  segmentActive: { backgroundColor: colors.surface, borderColor: colors.goldBorder },
  label: { ...typography.label, color: colors.textSecondary, flexShrink: 1, minWidth: 0 },
  labelActive: { color: colors.goldText, fontWeight: "700" },
  count: { ...typography.micro, ...tabularNums, color: colors.textMuted, flexShrink: 0 },
  countActive: { color: colors.goldText },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    height: touchTarget.min,
    paddingLeft: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  input: { flex: 1, minWidth: 0, height: "100%", paddingVertical: 0, ...typography.body, color: colors.text },
  clear: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
});
