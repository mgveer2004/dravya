import Ionicons from "@expo/vector-icons/Ionicons";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, spacing, touchTarget, typography } from "../../../theme/tokens";

type Props = {
  label: string;
  onPress: () => void;
  selected?: boolean;
  /** Muted right-aligned text (an entity count). */
  trailing?: string | number;
  /** Optional leading icon / glyph. */
  leading?: ReactNode;
  accessibilityLabel?: string;
  /** Reserve the check column (menus that pick a value). Action menus turn it off. */
  checkable?: boolean;
};

/** One crisp single-line row of an anchored dropdown: label, optional right-aligned count, burnished-gold check when active. */
export function MenuRow({ label, onPress, selected = false, trailing, leading, accessibilityLabel, checkable = true }: Props) {
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityState={{ selected }}
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={({ pressed }) => [styles.row, selected && styles.rowSelected, pressed && styles.rowPressed]}
    >
      {leading}
      <Text style={[styles.label, selected && styles.labelSelected]} numberOfLines={1}>
        {label}
      </Text>
      {trailing !== undefined ? <Text style={styles.trailing}>{trailing}</Text> : null}
      {checkable ? <View style={styles.check}>{selected ? <Ionicons name="checkmark" size={18} color={colors.goldText} /> : null}</View> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: touchTarget.min, paddingHorizontal: spacing.sm },
  rowSelected: { backgroundColor: colors.surfaceTint },
  rowPressed: { backgroundColor: colors.surfaceMuted },
  label: { flex: 1, ...typography.bodyStrong, fontWeight: "500", color: colors.text },
  labelSelected: { fontWeight: "700" },
  trailing: { ...typography.caption, color: colors.textMuted, fontVariant: ["tabular-nums"] },
  check: { width: 18, alignItems: "center" },
});
