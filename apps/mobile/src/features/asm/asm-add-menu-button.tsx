import Ionicons from "@expo/vector-icons/Ionicons";
import { useRef } from "react";
import { StyleSheet, Text, View, type HostInstance } from "react-native";
import { AnchoredMenu, useMenuAnchor } from "../../components/anchored-menu";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { colors, fontScale, radii, spacing, typography } from "../../theme/tokens";
import { EntityGlyph } from "../directory/components/entity-icons";
import { MenuRow } from "../directory/components/menu-row";

const MENU_WIDTH = 188;

/** ASM `+ Add`: a compact menu right under the button, Add Doctor / Add Chemist, each a full-page ASM screen. */
export function AsmAddMenuButton() {
  const open = useGuardedNavigate();
  const triggerRef = useRef<HostInstance | null>(null);
  const menu = useMenuAnchor(triggerRef);

  const go = (href: "/(asm)/add-doctor" | "/(asm)/add-chemist") => {
    menu.close();
    open(href);
  };

  return (
    <>
      <View ref={triggerRef} collapsable={false}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel="Add a doctor or chemist"
          accessibilityState={{ expanded: menu.visible }}
          onPress={menu.open}
          style={styles.button}
        >
          <Ionicons name="add" size={18} color={colors.onAction} />
          <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
            Add
          </Text>
        </PressableScale>
      </View>

      <AnchoredMenu visible={menu.visible} anchor={menu.anchor} onClose={menu.close} width={MENU_WIDTH} align="right" accessibilityLabel="Add menu">
        <MenuRow checkable={false} label="Add Doctor" onPress={() => go("/(asm)/add-doctor")} leading={<EntityGlyph kind="doctor" size={18} />} />
        <MenuRow checkable={false} label="Add Chemist" onPress={() => go("/(asm)/add-chemist")} leading={<EntityGlyph kind="chemist" size={18} />} />
      </AnchoredMenu>
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    height: 38,
    paddingLeft: spacing.sm,
    paddingRight: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.action,
  },
  label: { ...typography.button, color: colors.onAction },
});
