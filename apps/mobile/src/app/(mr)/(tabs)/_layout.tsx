import { Tabs } from "expo-router/js-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getMrTabScreenOptions, pillTabIcon } from "../../../components/mr-tab-options";
import { useDmUnreadCount } from "../../../features/messages/use-messages";

/**
 * MR 5-tab bar (icon-only): Home | Directory | Messages | Products | Profile. Only real tabs live here: in Expo Router 58
 * a Tabs navigator redirects to its initial tab whenever a hidden (`href: null`) or undeclared route is focused, so every
 * flow / full-page screen (planner, add forms, entity profiles, Alerts, chat) lives in the parent Stack in `(mr)/_layout.tsx`
 * instead. The Messages badge counts unread direct messages only; system alerts keep their own count on the Home bell.
 */
export default function MrTabsLayout() {
  const dmUnread = useDmUnreadCount();
  const insets = useSafeAreaInsets();

  return (
    <Tabs screenOptions={getMrTabScreenOptions(insets.bottom)}>
      <Tabs.Screen name="index" options={{ title: "Home", tabBarAccessibilityLabel: "Home", tabBarIcon: pillTabIcon("home", "home-outline") }} />
      <Tabs.Screen name="directory" options={{ title: "Directory", tabBarAccessibilityLabel: "Directory", tabBarIcon: pillTabIcon("people", "people-outline") }} />
      <Tabs.Screen
        name="messages"
        options={{
          title: "Messages",
          tabBarAccessibilityLabel: dmUnread > 0 ? `Messages, ${dmUnread} unread` : "Messages",
          tabBarIcon: pillTabIcon("chatbubble-ellipses", "chatbubble-ellipses-outline"),
          tabBarBadge: dmUnread > 0 ? (dmUnread > 99 ? "99+" : dmUnread) : undefined,
        }}
      />
      <Tabs.Screen name="products" options={{ title: "Products", tabBarAccessibilityLabel: "Products", tabBarIcon: pillTabIcon("medkit", "medkit-outline") }} />
      <Tabs.Screen name="profile" options={{ title: "Profile", tabBarAccessibilityLabel: "Profile", tabBarIcon: pillTabIcon("person", "person-outline") }} />
    </Tabs>
  );
}
