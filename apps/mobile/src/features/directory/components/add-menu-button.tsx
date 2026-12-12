import Ionicons from "@expo/vector-icons/Ionicons";
import { useRef } from "react";
import { useRouter } from "expo-router";
import { StyleSheet, Text, View, type HostInstance } from "react-native";
import { AnchoredMenu, useMenuAnchor } from "../../../components/anchored-menu";
import { PressableScale } from "../../../components/pressable-scale";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, typography } from "../../../theme/tokens";
import { navigationGate } from "../../../utils/press-gate";
import { EntityGlyph } from "./entity-icons";
import { MenuRow } from "./menu-row";

const MENU_WIDTH = 188;

/** `+ Add` button; tapping opens a compact menu right under it: Add Doctor / Add Chemist (each a full-page screen). */
export function AddMenuButton() {
  const router = useRouter();
  const triggerRef = useRef<HostInstance | null>(null);
  const menu = useMenuAnchor(triggerRef);

  const go = useSinglePress((route: "/(mr)/add-doctor" | "/(mr)/add-chemist") => {
    menu.close();
    router.push(route);
  }, navigationGate);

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
        <MenuRow checkable={false} label="Add Doctor" onPress={() => go("/(mr)/add-doctor")} leading={<EntityGlyph kind="doctor" size={18} />} />
        <MenuRow checkable={false} label="Add Chemist" onPress={() => go("/(mr)/add-chemist")} leading={<EntityGlyph kind="chemist" size={18} />} />
      </AnchoredMenu>
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 38,
    paddingLeft: 12,
    paddingRight: 16,
    borderRadius: radii.pill,
    backgroundColor: colors.action,
  },
  label: { ...typography.button, color: colors.onAction },
});
