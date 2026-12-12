import Ionicons from "@expo/vector-icons/Ionicons";
import { useRef } from "react";
import { Pressable, StyleSheet, Text, View, type HostInstance } from "react-native";
import { AnchoredMenu, useMenuAnchor } from "../../../components/anchored-menu";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import { ENTITY_TYPE_OPTIONS, type EntityTypeFilter } from "../entries";
import { MenuRow } from "./menu-row";

type Props = { value: EntityTypeFilter; onChange: (value: EntityTypeFilter) => void; counts?: Partial<Record<EntityTypeFilter, number>> };

const MENU_WIDTH = 270;

/** Pill showing the current entity type; tapping drops a compact menu right under it (not a bottom sheet). */
export function EntityTypeDropdown({ value, onChange, counts }: Props) {
  const triggerRef = useRef<HostInstance | null>(null);
  const menu = useMenuAnchor(triggerRef);
  const current = ENTITY_TYPE_OPTIONS.find((option) => option.value === value) ?? ENTITY_TYPE_OPTIONS[0]!;

  return (
    <>
      <View ref={triggerRef} collapsable={false} style={styles.anchor}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Entity type: ${current.label}. Tap to change`}
          accessibilityState={{ expanded: menu.visible }}
          onPress={menu.open}
          style={({ pressed }) => [styles.pill, pressed && styles.pillPressed]}
        >
          <Ionicons name="filter-outline" size={16} color={colors.goldText} />
          <Text style={styles.pillLabel} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {current.label}
          </Text>
          <Ionicons name={menu.visible ? "chevron-up" : "chevron-down"} size={16} color={colors.textMuted} />
        </Pressable>
      </View>

      <AnchoredMenu visible={menu.visible} anchor={menu.anchor} onClose={menu.close} width={MENU_WIDTH} accessibilityLabel="Entity type menu">
        {ENTITY_TYPE_OPTIONS.map((option) => (
          <MenuRow
            key={option.value}
            label={option.label}
            selected={option.value === value}
            trailing={counts?.[option.value]}
            onPress={() => {
              onChange(option.value);
              menu.close();
            }}
          />
        ))}
      </AnchoredMenu>
    </>
  );
}

const styles = StyleSheet.create({
  anchor: { alignSelf: "flex-start", flexShrink: 1 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    flexShrink: 1,
    gap: spacing.xs,
    minHeight: 40,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.surface,
  },
  pillPressed: { backgroundColor: colors.tabActivePill },
  pillLabel: { flexShrink: 1, ...typography.bodyStrong, color: colors.text },
});
