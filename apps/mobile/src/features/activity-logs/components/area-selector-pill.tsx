import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../../theme/tokens";
import type { AreaSummary } from "../area-scope";
import { AreaPickerSheet } from "./area-picker-sheet";

type AreaSelectorPillProps = { label: string; options: readonly AreaSummary[]; active: string; multiArea: boolean; maxWidth: number; onSelect: (value: string) => void };

/**
 * Gold pill on the right of the `Activity Logs` title (`Dev Jayanagar ▾`). One Area: a static pill. 2+ Areas: tapping
 * opens the Area picker sheet; choosing an Area closes it.
 */
export function AreaSelectorPill({ label, options, active, multiArea, maxWidth, onSelect }: AreaSelectorPillProps) {
  const [open, setOpen] = useState(false);
  const text = (
    <Text style={styles.text} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
      {label}
    </Text>
  );

  if (!multiArea) {
    return (
      <View style={[styles.pill, { maxWidth }]} accessible accessibilityLabel={`Area: ${label}`}>
        <Ionicons name="location-outline" size={14} color={colors.goldText} />
        {text}
      </View>
    );
  }

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Area: ${label}. Tap to switch Area`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
        hitSlop={{ top: 6, bottom: 6 }}
        style={({ pressed }) => [styles.pill, { maxWidth }, pressed && styles.pressed]}
      >
        <Ionicons name="location-outline" size={14} color={colors.goldText} />
        {text}
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={14} color={colors.goldText} />
      </Pressable>
      <AreaPickerSheet
        visible={open}
        options={options}
        active={active}
        onClose={() => setOpen(false)}
        onSelect={(value) => {
          setOpen(false);
          onSelect(value);
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexShrink: 1,
    minWidth: 0,
    minHeight: touchTarget.min - 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.tabActivePill,
  },
  pressed: { opacity: 0.85 },
  text: { ...typography.label, color: colors.goldText, flexShrink: 1, minWidth: 0 },
});
