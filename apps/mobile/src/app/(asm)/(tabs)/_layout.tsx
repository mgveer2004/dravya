import { Tabs } from "expo-router/js-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getPillTabScreenOptions, pillTabIcon } from "../../../components/mr-tab-options";
import { useDmUnreadCount } from "../../../features/messages/use-messages";

/**
 * ASM 5-tab bar (icon-only): Home | Routes | Messages | Approvals | Team. Only real tabs live here; chat, Alerts, the live
 * map and the profile are Stack screens in `(asm)/_layout.tsx`. The Messages badge counts unread direct messages only.
 */
export default function AsmTabsLayout() {
  const dmUnread = useDmUnreadCount();
  const insets = useSafeAreaInsets();

  return (
    <Tabs screenOptions={getPillTabScreenOptions(insets.bottom)}>
      <Tabs.Screen name="index" options={{ title: "Home", tabBarAccessibilityLabel: "Home", tabBarIcon: pillTabIcon("home", "home-outline") }} />
      <Tabs.Screen name="routes" options={{ title: "Routes", tabBarAccessibilityLabel: "Routes", tabBarIcon: pillTabIcon("map", "map-outline") }} />
      <Tabs.Screen
        name="messages"
        options={{
          title: "Messages",
          tabBarAccessibilityLabel: dmUnread > 0 ? `Messages, ${dmUnread} unread` : "Messages",
          tabBarIcon: pillTabIcon("chatbubble-ellipses", "chatbubble-ellipses-outline"),
          tabBarBadge: dmUnread > 0 ? (dmUnread > 99 ? "99+" : dmUnread) : undefined,
        }}
      />
      <Tabs.Screen
        name="approvals"
        options={{ title: "Approvals", tabBarAccessibilityLabel: "Approvals", tabBarIcon: pillTabIcon("checkmark-done-circle", "checkmark-done-circle-outline") }}
      />
      <Tabs.Screen name="team" options={{ title: "Team", tabBarAccessibilityLabel: "Team", tabBarIcon: pillTabIcon("people", "people-outline") }} />
    </Tabs>
  );
}
