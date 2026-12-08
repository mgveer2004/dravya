import { Tabs } from "expo-router/js-tabs";
import { tabIcon, TAB_BAR_SCREEN_OPTIONS } from "../../components/tab-options";
import { useMorningPrefetchAutoRun, useUnreadCount } from "../../home/use-home-data";

/** MR 4-tab shell: Home | Directory | Planner | Alerts. Screens that belong to a flow (not a tab) are hidden from the bar. */
export default function MrLayout() {
  const unread = useUnreadCount();
  // Once per IST day: when the session is ready online, and again on foreground / reconnect.
  useMorningPrefetchAutoRun(true);

  return (
    <Tabs screenOptions={TAB_BAR_SCREEN_OPTIONS}>
      <Tabs.Screen name="index" options={{ title: "Home", tabBarIcon: tabIcon("home", "home-outline") }} />
      <Tabs.Screen name="directory" options={{ title: "Directory", tabBarIcon: tabIcon("people", "people-outline") }} />
      <Tabs.Screen name="planner" options={{ title: "Planner", tabBarIcon: tabIcon("calendar", "calendar-outline") }} />
      <Tabs.Screen
        name="notifications"
        options={{
          title: "Alerts",
          tabBarIcon: tabIcon("notifications", "notifications-outline"),
          tabBarBadge: unread > 0 ? (unread > 99 ? "99+" : unread) : undefined,
        }}
      />
      <Tabs.Screen name="route-preview" options={{ href: null }} />
      <Tabs.Screen name="add-doctor" options={{ href: null }} />
      <Tabs.Screen name="add-chemist" options={{ href: null }} />
    </Tabs>
  );
}
