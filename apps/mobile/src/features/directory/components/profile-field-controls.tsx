import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, sizes, spacing, touchTarget, typography } from "../../../theme/tokens";
import type { FieldAction } from "../profile-edit";

type Props = { action: FieldAction; label: string; onPress: (action: FieldAction) => void };

/** Quiet trailing control of an MR-fillable field: gold `+ Add` pill while empty, a pencil once filled (always editable). */
export function FieldActionControl({ action, label, onPress }: Props) {
  const press = useSinglePress(() => onPress(action));
  if (action.mode === "add") {
    return (
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`Add ${label}`}
        onPress={press}
        hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
        style={styles.add}
      >
        <Ionicons name="add" size={14} color={colors.goldText} />
        <Text style={styles.addText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          Add
        </Text>
      </PressableScale>
    );
  }
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={`Edit ${label}`} onPress={press} style={styles.edit}>
      <Ionicons name="create-outline" size={18} color={colors.goldText} />
    </PressableScale>
  );
}

/** Muted `Not added` placeholder for an empty field. */
export function NotAdded() {
  return (
    <Text style={styles.notAdded} numberOfLines={1}>
      Not added
    </Text>
  );
}

/** One-line quiet note under a card (e.g. `Details can be updated once synced`). */
export function QuietNote({ text }: { text: string }) {
  return (
    <View style={styles.note}>
      <Ionicons name="cloud-offline-outline" size={14} color={colors.textMuted} />
      <Text style={styles.noteText} numberOfLines={2}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  add: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    height: sizes.pill,
    paddingHorizontal: 10,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.tabActivePill,
  },
  addText: { ...typography.micro, color: colors.goldText },
  edit: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginRight: -spacing.xs },
  notAdded: { ...typography.body, color: colors.textMuted },
  note: { flexDirection: "row", alignItems: "center", gap: 6 },
  noteText: { flexShrink: 1, ...typography.caption, color: colors.textMuted },
});
