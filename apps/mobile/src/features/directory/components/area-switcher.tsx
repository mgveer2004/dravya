import Ionicons from "@expo/vector-icons/Ionicons";
import { useRef } from "react";
import { Pressable, StyleSheet, Text, View, type HostInstance } from "react-native";
import { AnchoredMenu, useMenuAnchor } from "../../../components/anchored-menu";
import { colors, radii, typography } from "../../../theme/tokens";
import { areaOptionLabel, areaPillLabel, isMultiArea, type AreaOption } from "../area-switcher";
import { MenuRow } from "./menu-row";

type Props = {
  areas: readonly AreaOption[];
  activeId: string | null;
  onChange: (areaId: string) => void;
  /** Multi-Area only: a first `All Areas` row, selected while `activeId` is null. The MR Directory never passes it. */
  allAreas?: { label: string; onSelect: () => void };
};

const MENU_WIDTH = 300;

/**
 * Gold-tinted Area pill beside `Directory`. One Area: a static pill (`DEV-TST-01`). 2+ Areas: `CODE + N` with a chevron;
 * tapping drops a compact menu directly below listing every Area (`Area Name · CODE`).
 */
export function AreaSwitcher({ areas, activeId, onChange, allAreas }: Props) {
  const triggerRef = useRef<HostInstance | null>(null);
  const menu = useMenuAnchor(triggerRef);
  const showingAll = allAreas !== undefined && activeId === null && isMultiArea(areas);
  const label = showingAll ? `${allAreas.label} · ${areas.length}` : areaPillLabel(areas, activeId);
  if (label === null) return null;

  if (!isMultiArea(areas)) {
    return (
      <View style={styles.pill}>
        <Text style={styles.text} numberOfLines={1}>
          {label}
        </Text>
      </View>
    );
  }

  return (
    <>
      <View ref={triggerRef} collapsable={false}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Territory: ${label}. Tap to switch Area`}
          accessibilityState={{ expanded: menu.visible }}
          onPress={menu.open}
          hitSlop={6}
          style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
        >
          <Text style={styles.text} numberOfLines={1}>
            {label}
          </Text>
          <Ionicons name={menu.visible ? "chevron-up" : "chevron-down"} size={13} color={colors.goldText} />
        </Pressable>
      </View>

      <AnchoredMenu visible={menu.visible} anchor={menu.anchor} onClose={menu.close} width={MENU_WIDTH} accessibilityLabel="Area menu">
        {allAreas ? (
          <MenuRow
            label={allAreas.label}
            selected={showingAll}
            trailing={areas.length}
            onPress={() => {
              allAreas.onSelect();
              menu.close();
            }}
          />
        ) : null}
        {areas.map((area) => (
          <MenuRow
            key={area.id}
            label={areaOptionLabel(area)}
            selected={area.id === activeId}
            onPress={() => {
              onChange(area.id);
              menu.close();
            }}
          />
        ))}
      </AnchoredMenu>
    </>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    maxWidth: 170,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.tabActivePill,
  },
  pressed: { opacity: 0.85 },
  text: { ...typography.micro, color: colors.goldText, flexShrink: 1 },
});
