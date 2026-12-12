import Ionicons from "@expo/vector-icons/Ionicons";
import { useRef } from "react";
import { Pressable, StyleSheet, Text, View, type HostInstance } from "react-native";
import { AnchoredMenu, useMenuAnchor } from "../../../components/anchored-menu";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import { TIER_FILTER_OPTIONS, type TierFilter } from "../entries";
import { CLINIC_TIER_LABEL } from "../models";
import { MenuRow } from "./menu-row";

type Props = { value: TierFilter; onChange: (value: TierFilter) => void; counts?: Partial<Record<TierFilter, number>> };

const MENU_WIDTH = 240;

/** Compact `Tier ▾` pill beside `All Entities ▾`: drops an anchored menu of Clinic Tiers with Area counts. */
export function TierDropdown({ value, onChange, counts }: Props) {
  const triggerRef = useRef<HostInstance | null>(null);
  const menu = useMenuAnchor(triggerRef);
  const active = value !== "ALL";
  const label = active ? CLINIC_TIER_LABEL[value] : "Tier";

  return (
    <>
      <View ref={triggerRef} collapsable={false} style={styles.anchor}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Clinic tier: ${active ? label : "All Tiers"}. Tap to change`}
          accessibilityState={{ expanded: menu.visible }}
          onPress={menu.open}
          style={({ pressed }) => [styles.pill, active && styles.pillActive, pressed && styles.pillPressed]}
        >
          <Text style={[styles.pillLabel, active && styles.pillLabelActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {label}
          </Text>
          <Ionicons name={menu.visible ? "chevron-up" : "chevron-down"} size={16} color={active ? colors.goldText : colors.textMuted} />
        </Pressable>
      </View>

      <AnchoredMenu visible={menu.visible} anchor={menu.anchor} onClose={menu.close} width={MENU_WIDTH} align="right" accessibilityLabel="Clinic tier menu">
        {TIER_FILTER_OPTIONS.map((option) => (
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
  anchor: { flexShrink: 0 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    minHeight: 40,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.surface,
  },
  pillActive: { backgroundColor: colors.tabActivePill },
  pillPressed: { backgroundColor: colors.tabActivePill },
  pillLabel: { ...typography.bodyStrong, color: colors.text },
  pillLabelActive: { color: colors.goldText },
});
