import { Stack } from "expo-router";
import { useMorningPrefetchAutoRun } from "../../home/use-home-data";
import { colors } from "../../theme/tokens";

/** Land on the tab bar; flow / full-page screens (planner, add forms, doctor + chemist profiles) push above it. */
export const unstable_settings = { anchor: "(tabs)" };

/**
 * MR shell: a Stack whose root screen is the 5-tab bar (`(tabs)`). Everything that is not a tab (planner, schedule,
 * route preview, add-doctor / add-chemist, doctor/[id], chemist/[id], quick-action pages) is a Stack screen, so opening it
 * never triggers the Tabs "hidden route -> redirect to Home" behaviour, and back returns to the tab it was opened from.
 */
export default function MrLayout() {
  // Once per IST day: when the session is ready online, and again on foreground / reconnect.
  useMorningPrefetchAutoRun(true);

  return (
    // Android's default transition cross-fades both screens (alpha 0 -> 1), so the outgoing page shows through the
    // incoming one. A slide keeps every frame fully opaque.
    <Stack screenOptions={{ headerShown: false, animation: "slide_from_right", contentStyle: { backgroundColor: colors.background } }}>
      {/* An edge swipe would fight map panning; the top-bar Back (or Android back) leaves while tracking keeps running. */}
      <Stack.Screen name="live-route" options={{ gestureEnabled: false }} />
    </Stack>
  );
}
