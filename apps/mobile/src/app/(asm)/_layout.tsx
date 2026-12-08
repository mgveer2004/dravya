import { Tabs } from "expo-router/js-tabs";
import { tabIcon, TAB_BAR_SCREEN_OPTIONS } from "../../components/tab-options";

/** ASM 4-tab shell: Home | Approvals | Routes | Planner. Notifications, Directory and Add are reached from Home. */
export default function AsmLayout() {
  return (
    <Tabs screenOptions={TAB_BAR_SCREEN_OPTIONS}>
      <Tabs.Screen name="index" options={{ title: "Home", tabBarIcon: tabIcon("home", "home-outline") }} />
      <Tabs.Screen name="approvals" options={{ title: "Approvals", tabBarIcon: tabIcon("checkmark-done-circle", "checkmark-done-circle-outline") }} />
      <Tabs.Screen name="routes" options={{ title: "Routes", tabBarIcon: tabIcon("map", "map-outline") }} />
      <Tabs.Screen name="planner" options={{ title: "Planner", tabBarIcon: tabIcon("calendar", "calendar-outline") }} />
      <Tabs.Screen name="notifications" options={{ href: null }} />
      <Tabs.Screen name="directory" options={{ href: null }} />
      <Tabs.Screen name="add-entity" options={{ href: null }} />
    </Tabs>
  );
}
