import { Tabs } from "expo-router/js-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getPillTabScreenOptions, pillTabIcon } from "../../../components/mr-tab-options";
import { useAsmPendingApprovals } from "../../../features/asm/use-asm-home-view";
import { useDmUnreadCount } from "../../../features/messages/use-messages";

/**
 * ASM 5-tab bar (icon-only): Home | Routes | Messages | Approvals | Team. Only real tabs live here; chat, Alerts, the live
 * map, the profile and the menu-drawer screens are Stack screens in `(asm)/_layout.tsx`. The Messages badge counts unread
 * direct messages only; the Approvals badge (profiles + links + ad-hoc) reads the cached ASM Home entry.
 */
export default function AsmTabsLayout() {
  const dmUnread = useDmUnreadCount();
  const pendingApprovals = useAsmPendingApprovals();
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
        options={{
          title: "Approvals",
          tabBarAccessibilityLabel: pendingApprovals > 0 ? `Approvals, ${pendingApprovals} pending` : "Approvals",
          tabBarIcon: pillTabIcon("checkmark-done-circle", "checkmark-done-circle-outline"),
          tabBarBadge: pendingApprovals > 0 ? (pendingApprovals > 99 ? "99+" : pendingApprovals) : undefined,
        }}
      />
      <Tabs.Screen name="team" options={{ title: "Team", tabBarAccessibilityLabel: "Team", tabBarIcon: pillTabIcon("people", "people-outline") }} />
    </Tabs>
  );
}
