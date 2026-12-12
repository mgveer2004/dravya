import Ionicons from "@expo/vector-icons/Ionicons";
import type { ColorValue } from "react-native";
import type { TabsScreenOptions } from "expo-router/js-tabs";
import { colors, spacing, touchTarget } from "../theme/tokens";

type IconName = keyof typeof Ionicons.glyphMap;

/** Outdoor-readable bottom bar: solid surface, strong top border, large labels and >= 48 dp targets. */
export const TAB_BAR_SCREEN_OPTIONS: TabsScreenOptions = {
  headerShown: false,
  tabBarActiveTintColor: colors.goldText,
  tabBarInactiveTintColor: colors.textMuted,
  tabBarHideOnKeyboard: true,
  tabBarLabelStyle: { fontSize: 12, fontWeight: "600" },
  tabBarItemStyle: { minHeight: touchTarget.min, paddingVertical: spacing.xxs },
  tabBarStyle: {
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.borderTabBar,
    minHeight: 64,
  },
  tabBarBadgeStyle: { backgroundColor: colors.status.error.fg, color: colors.textInverse, fontWeight: "700" },
};

/** Filled icon while active, outline otherwise, so the active tab is not signalled by colour alone. */
export function tabIcon(active: IconName, inactive: IconName) {
  function TabBarIcon({ focused, color }: { focused: boolean; color: ColorValue }) {
    return <Ionicons name={focused ? active : inactive} size={26} color={typeof color === "string" ? color : colors.textMuted} />;
  }
  return TabBarIcon;
}