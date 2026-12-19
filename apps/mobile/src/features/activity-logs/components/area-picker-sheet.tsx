import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SheetModal } from "../../../components/sheet-modal";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../../theme/tokens";
import { ALL_AREAS, areaCountsLine, type AreaSummary } from "../area-scope";

type AreaPickerSheetProps = { visible: boolean; options: readonly AreaSummary[]; active: string; onSelect: (value: string) => void; onClose: () => void };

/** Every assigned Area (plus `All Areas` with 2+) with its Micro-Area / Doctor / Chemist counts; the active one is checked. */
export function AreaPickerSheet({ visible, options, active, onSelect, onClose }: AreaPickerSheetProps) {
  return (
    <SheetModal visible={visible} title="Select Area" onClose={onClose}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
        {options.map((option) => {
          const selected = option.value === active;
          const counts = areaCountsLine(option);
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={`${option.label}. ${counts}`}
              onPress={() => onSelect(option.value)}
              style={({ pressed }) => [styles.row, selected && styles.rowActive, pressed && !selected && styles.rowPressed]}
            >
              <View style={[styles.icon, selected && styles.iconActive]}>
                <Ionicons name={option.value === ALL_AREAS ? "layers-outline" : "location-outline"} size={18} color={selected ? colors.goldText : colors.textSecondary} />
              </View>
              <View style={styles.texts}>
                <Text style={[styles.label, selected && styles.labelActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                  {option.label}
                </Text>
                <Text style={styles.counts} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                  {counts}
                </Text>
              </View>
              {selected ? <Ionicons name="checkmark-circle" size={22} color={colors.goldText} /> : <View style={styles.checkSpace} />}
            </Pressable>
          );
        })}
      </ScrollView>
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  list: { gap: spacing.xs, paddingBottom: spacing.xxs },
  row: {
    minHeight: touchTarget.comfortable + spacing.xs,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  rowActive: { backgroundColor: colors.tabActivePill, borderColor: colors.goldBorder },
  rowPressed: { backgroundColor: colors.surfaceTint },
  icon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  iconActive: { borderColor: colors.goldBorder, backgroundColor: colors.goldBadge },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  label: { ...typography.cardTitle, color: colors.text },
  labelActive: { color: colors.goldText, fontWeight: "700" },
  counts: { ...typography.caption, color: colors.textSecondary },
  checkSpace: { width: 22 },
});
