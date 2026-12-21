import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { OptionPickerField } from "../../../components/option-picker-field";
import { colors, radii, sizes, spacing, typography } from "../../../theme/tokens";
import { microAreasInArea, selectArea, stateCityLabel, type TerritorySelection, type TerritoryTree } from "../territory-picker";

type Props = {
  tree: TerritoryTree;
  selection: TerritorySelection;
  onChange: (selection: TerritorySelection) => void;
  microAreaError?: string | null;
  missingMicroAreaNote?: string;
};

const MR_MISSING_MICRO_AREA_NOTE = "Micro-Area missing? Ask your ASM to add it to your Area, then reopen this screen.";

/**
 * Area-first territory block: State & City are a read-only summary of the chosen Area, the Area is locked when the MR
 * has only one (otherwise a dropdown of their own Areas), and the Micro-Area list is filtered to that Area.
 */
export function TerritoryPickerFields({ tree, selection, onChange, microAreaError, missingMicroAreaNote = MR_MISSING_MICRO_AREA_NOTE }: Props) {
  const microAreas = microAreasInArea(tree, selection.areaId);
  const lockedArea = tree.areas.length === 1 ? tree.areas[0]! : null;
  const summary = stateCityLabel(tree, selection);

  return (
    <View style={styles.group}>
      <View style={styles.summaryRow}>
        <Ionicons name="location-outline" size={16} color={colors.textMuted} />
        <Text style={styles.summaryLabel}>State & City</Text>
        <Text style={styles.summaryValue} numberOfLines={1}>
          {summary ?? (tree.areas.length === 0 ? "No Area assigned yet" : "Pick an Area")}
        </Text>
      </View>

      {lockedArea ? (
        <View style={styles.lockedField} accessibilityLabel={`Area: ${lockedArea.name}, assigned to you`}>
          <Text style={styles.lockedLabel}>Area</Text>
          <View style={styles.lockedValueRow}>
            <Text style={styles.lockedValue} numberOfLines={1}>
              {lockedArea.name}
            </Text>
            <Text style={styles.lockedCode} numberOfLines={1}>
              {lockedArea.code}
            </Text>
            <Ionicons name="lock-closed-outline" size={16} color={colors.textMuted} />
          </View>
        </View>
      ) : (
        <OptionPickerField
          label="Area*"
          placeholder="Select one of your Areas"
          options={tree.areas.map((area) => ({ id: area.id, label: area.name, sublabel: area.code }))}
          selectedId={selection.areaId}
          onSelect={(areaId) => onChange(selectArea(tree, selection, areaId))}
          emptyMessage="You have no Area assigned yet."
        />
      )}

      <OptionPickerField
        label="Micro-Area*"
        placeholder={selection.areaId ? "Select micro-area" : "Select an area first"}
        options={microAreas.map((microArea) => ({ id: microArea.id, label: microArea.name }))}
        selectedId={selection.microAreaId}
        onSelect={(microAreaId) => onChange({ ...selection, microAreaId })}
        disabled={selection.areaId === null}
        searchable
        error={microAreaError}
        emptyMessage="This Area has no Micro-Areas yet."
      />
      <Text style={styles.note}>{missingMicroAreaNote}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: spacing.sm },
  summaryRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  summaryLabel: { ...typography.label, color: colors.textSecondary },
  summaryValue: { flex: 1, ...typography.bodyStrong, color: colors.text, textAlign: "right" },
  lockedField: { gap: spacing.xs },
  lockedLabel: { ...typography.label, color: colors.textSecondary },
  lockedValueRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    height: sizes.input,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderDisabled,
    backgroundColor: colors.surfaceMuted,
  },
  lockedValue: { flexShrink: 1, ...typography.body, color: colors.text },
  lockedCode: { flex: 1, ...typography.caption, color: colors.textMuted },
  note: { ...typography.caption, color: colors.textMuted },
});
