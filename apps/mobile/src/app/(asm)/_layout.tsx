import { Stack } from "expo-router";
import { colors } from "../../theme/tokens";

/** Land on the tab bar; chat, Alerts, the live map, the profile and the menu-drawer screens push above it. */
export const unstable_settings = { anchor: "(tabs)" };

/**
 * ASM shell: a Stack whose root screen is the 5-tab bar (`(tabs)`). Everything that is not a tab is a Stack screen, so
 * opening it never triggers the Tabs "hidden route -> redirect to Home" behaviour, and Back returns to the tab it came from.
 */
export default function AsmLayout() {
  return (
    <Stack screenOptions={{ headerShown: false, animation: "slide_from_right", contentStyle: { backgroundColor: colors.background } }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="messages/[peerId]" />
      <Stack.Screen name="mr/[mrId]/index" />
      <Stack.Screen name="mr/[mrId]/eod" />
      <Stack.Screen name="notifications" />
      {/* An edge swipe would fight map panning; the top-bar Back (or Android back) leaves. */}
      <Stack.Screen name="live-map" options={{ gestureEnabled: false }} />
      <Stack.Screen name="profile" />
      <Stack.Screen name="active-mrs" />
      <Stack.Screen name="visits-met" />
      <Stack.Screen name="todays-pob" />
      <Stack.Screen name="directory" />
      <Stack.Screen name="add-doctor" />
      <Stack.Screen name="add-chemist" />
      <Stack.Screen name="doctor/[id]" />
      <Stack.Screen name="chemist/[id]" />
      <Stack.Screen name="territories" />
      <Stack.Screen name="eod-reports" />
      <Stack.Screen name="activity-log" />
      <Stack.Screen name="products" />
      <Stack.Screen name="planner" />
    </Stack>
  );
}
