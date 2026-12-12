import Ionicons from "@expo/vector-icons/Ionicons";
import { MAX_CHEMIST_LINK_DISTANCE_METERS, type ChemistLinkTier } from "@dravya/shared";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { colors, radii, sizes, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import { distanceLabel, type LinkOption } from "../tiered-links";
import { TierPills } from "./tier-pills";

/** Micro-Area lists are small, but a cap keeps the form light; search narrows anything beyond it. */
const MAX_ROWS = 40;

type Props = {
  partner: "chemist" | "doctor";
  options: readonly LinkOption[];
  query: string;
  onQueryChange: (query: string) => void;
  onToggle: (option: LinkOption) => void;
  onTierChange: (option: LinkOption, tier: ChemistLinkTier) => void;
  /** Explains why the list is empty (no Micro-Area, no pin, nobody active nearby). */
  emptyMessage: string;
  error?: string | null;
};

/**
 * Section 5 multi-select: every ACTIVE partner of the Micro-Area with its Haversine distance from this entity's pin.
 * Partners beyond 200 m are listed as out of range and cannot be picked (the rule applies to all three tiers).
 */
export function TieredLinkSection({ partner, options, query, onQueryChange, onToggle, onTierChange, emptyMessage, error }: Props) {
  const shown = options.slice(0, MAX_ROWS);
  const selectedCount = options.filter((option) => option.selection !== null).length;
  const noun = partner === "chemist" ? "chemists" : "doctors";

  return (
    <View style={styles.group}>
      <Text style={styles.hint}>
        {`Only ${noun} within ${MAX_CHEMIST_LINK_DISTANCE_METERS}m of the pin can be linked. Pick a tier for each: one Primary chemist per doctor.`}
      </Text>
      <View style={styles.searchBox}>
        <Ionicons name="search-outline" size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={onQueryChange}
          placeholder={`Search ${noun} in this Micro-Area`}
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.goldFocus}
          autoCorrect={false}
          accessibilityLabel={`Search ${noun}`}
          style={styles.searchInput}
        />
      </View>
      {selectedCount > 0 ? <Text style={styles.count}>{`${selectedCount} selected`}</Text> : null}
      {shown.length === 0 ? <Text style={styles.empty}>{query.trim() === "" ? emptyMessage : "No matches."}</Text> : null}

      {shown.map((option) => {
        const selected = option.selection !== null;
        const blocked = !option.selectable && !selected;
        return (
          <View key={option.id} style={[styles.row, selected && styles.rowSelected]}>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: selected, disabled: blocked }}
              accessibilityLabel={`${option.name}, ${option.blockedReason ?? (option.distanceMeters !== null ? distanceLabel(option.distanceMeters) : "")}`}
              disabled={blocked}
              onPress={() => onToggle(option)}
              style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
            >
              <Ionicons
                name={selected ? "checkbox" : "square-outline"}
                size={22}
                color={selected ? colors.goldText : blocked ? colors.borderInput : colors.textMuted}
              />
              <View style={styles.rowText}>
                <Text style={[styles.name, blocked && styles.nameBlocked]} numberOfLines={1}>
                  {option.name}
                </Text>
                {option.detail ? (
                  <Text style={styles.detail} numberOfLines={1}>
                    {option.detail}
                  </Text>
                ) : null}
              </View>
              <Text style={[styles.distance, blocked && styles.distanceBlocked]} numberOfLines={1}>
                {option.blockedReason ?? (option.distanceMeters !== null ? distanceLabel(option.distanceMeters) : "")}
              </Text>
            </Pressable>
            {option.selection ? (
              <TierPills
                value={option.selection.tier}
                primaryAllowed={option.primaryAllowed}
                onChange={(tier) => onTierChange(option, tier)}
                partnerName={option.name}
              />
            ) : null}
          </View>
        );
      })}
      {options.length > MAX_ROWS ? <Text style={styles.more}>{`Showing ${MAX_ROWS} of ${options.length}. Search to narrow the list.`}</Text> : null}

      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: spacing.xs },
  hint: { ...typography.caption, color: colors.textSecondary },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    height: sizes.input,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  searchInput: { flex: 1, height: "100%", padding: 0, ...typography.body, color: colors.text },
  count: { ...typography.label, color: colors.goldText },
  empty: { ...typography.caption, color: colors.textSecondary, paddingVertical: spacing.xs, textAlign: "center" },
  row: { gap: spacing.xs, padding: spacing.xs, borderRadius: radii.sm, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  rowSelected: { borderColor: colors.goldBorder, backgroundColor: colors.surfaceTint },
  rowMain: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: touchTarget.min },
  pressed: { opacity: 0.85 },
  rowText: { flex: 1, gap: 2 },
  name: { ...typography.bodyStrong, color: colors.text },
  nameBlocked: { color: colors.textMuted },
  detail: { ...typography.caption, color: colors.textSecondary },
  distance: { flexShrink: 0, maxWidth: "45%", ...typography.label, ...tabularNums, color: colors.status.success.fg },
  distanceBlocked: { color: colors.textMuted },
  more: { ...typography.caption, color: colors.textMuted, textAlign: "center" },
  error: { ...typography.caption, color: colors.danger },
});
