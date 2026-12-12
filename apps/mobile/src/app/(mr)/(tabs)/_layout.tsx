import { Tabs } from "expo-router/js-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getMrTabScreenOptions, pillTabIcon } from "../../../components/mr-tab-options";
import { useUnreadCount } from "../../../home/use-home-data";

/**
 * MR 5-tab bar (icon-only): Home | Directory | Inbox | Products | Profile. Only real tabs live here: in Expo Router 58
 * a Tabs navigator redirects to its initial tab whenever a hidden (`href: null`) or undeclared route is focused, so every
 * flow / full-page screen (planner, add forms, entity profiles) lives in the parent Stack in `(mr)/_layout.tsx` instead.
 */
export default function MrTabsLayout() {
  const unread = useUnreadCount();
  const insets = useSafeAreaInsets();

  return (
    <Tabs screenOptions={getMrTabScreenOptions(insets.bottom)}>
      <Tabs.Screen name="index" options={{ title: "Home", tabBarAccessibilityLabel: "Home", tabBarIcon: pillTabIcon("home", "home-outline") }} />
      <Tabs.Screen name="directory" options={{ title: "Directory", tabBarAccessibilityLabel: "Directory", tabBarIcon: pillTabIcon("people", "people-outline") }} />
      <Tabs.Screen
        name="notifications"
        options={{
          title: "Inbox",
          tabBarAccessibilityLabel: unread > 0 ? `Inbox, ${unread} unread` : "Inbox",
          tabBarIcon: pillTabIcon("chatbubble-ellipses", "chatbubble-ellipses-outline"),
          tabBarBadge: unread > 0 ? (unread > 99 ? "99+" : unread) : undefined,
        }}
      />
      <Tabs.Screen name="products" options={{ title: "Products", tabBarAccessibilityLabel: "Products", tabBarIcon: pillTabIcon("medkit", "medkit-outline") }} />
      <Tabs.Screen name="profile" options={{ title: "Profile", tabBarAccessibilityLabel: "Profile", tabBarIcon: pillTabIcon("person", "person-outline") }} />
    </Tabs>
  );
}
