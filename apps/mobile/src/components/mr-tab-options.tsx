import Ionicons from "@expo/vector-icons/Ionicons";
import type { TabsScreenOptions } from "expo-router/js-tabs";
import { StyleSheet, View, type ColorValue } from "react-native";
import { colors, radii, shadows, sizes, spacing, touchTarget } from "../theme/tokens";
import { getMrTabBarMetrics } from "./tab-bar-metrics";

type IconName = keyof typeof Ionicons.glyphMap;

/**
 * Icon-only 5-tab bar shared by the MR and ASM shells: white elevated surface, hairline top border, five equal 44dp+ touch
 * targets, active icon inside a soft champagne pill (48 x 36) in burnished gold, inactive icons in muted slate.
 */
export function getPillTabScreenOptions(bottomInset: number): TabsScreenOptions {
  const { height, paddingBottom } = getMrTabBarMetrics(bottomInset);
  return {
    headerShown: false,
    tabBarShowLabel: false,
    tabBarHideOnKeyboard: true,
    tabBarActiveTintColor: colors.goldText,
    tabBarInactiveTintColor: colors.textMuted,
    tabBarItemStyle: { minHeight: touchTarget.min, alignItems: "center", justifyContent: "center", paddingVertical: 0 },
    tabBarStyle: {
      backgroundColor: colors.surface,
      borderTopWidth: 1,
      borderTopColor: colors.borderTabBar,
      height,
      paddingBottom,
      paddingTop: spacing.xs,
      ...shadows.elevated,
    },
    tabBarBadgeStyle: { backgroundColor: colors.status.error.fg, color: colors.textInverse, fontSize: 11, fontWeight: "700" },
  };
}

export const getMrTabScreenOptions = getPillTabScreenOptions;

/** Outline icon when idle, filled icon on the champagne pill when focused. */
export function pillTabIcon(active: IconName, inactive: IconName) {
  function PillTabIcon({ focused, color }: { focused: boolean; color: ColorValue }) {
    return (
      <View style={[styles.pill, focused && styles.pillActive]}>
        <Ionicons name={focused ? active : inactive} size={24} color={typeof color === "string" ? color : colors.textMuted} />
      </View>
    );
  }
  return PillTabIcon;
}

const styles = StyleSheet.create({
  pill: { width: sizes.tabPillWidth, height: sizes.tabPillHeight, borderRadius: radii.pill, alignItems: "center", justifyContent: "center" },
  pillActive: { backgroundColor: colors.tabActivePill },
});
