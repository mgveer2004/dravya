import { QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import "../features/tracker/background-tasks";
import { BrandSplash } from "../components/brand";
import { ToastProvider } from "../components/toast";
import { PrivacyCurtain, ScreenSecurity } from "../security/screen-security";
import { queryClient } from "../services/runtime";
import { APP_ROUTES, type AppRoute } from "../session/onboarding-gate";
import { SessionProvider, useSession } from "../session/session-context";
import { colors } from "../theme/tokens";

type ScreenRoute = Exclude<AppRoute, typeof APP_ROUTES.loading>;

/**
 * Exactly one screen is reachable at a time: the one resolveAppRoute() picks. Stack.Protected redirects away from
 * any screen whose guard turns false, so no deep link or back gesture can skip a gate. While the gate is still
 * resolving, the last reachable screen stays mounted under the branded splash.
 */
function RootNavigator() {
  const { route } = useSession();
  const [active, setActive] = useState<ScreenRoute>(APP_ROUTES.login);
  if (route !== APP_ROUTES.loading && route !== active) setActive(route);
  const is = (r: ScreenRoute) => active === r;

  return (
    <View style={styles.root}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background }, gestureEnabled: false }}>
        <Stack.Protected guard={is(APP_ROUTES.login)}>
          <Stack.Screen name="(auth)/login" />
        </Stack.Protected>
        <Stack.Protected guard={is(APP_ROUTES.webOnlyRole)}>
          <Stack.Screen name="(auth)/web-only-role" />
        </Stack.Protected>
        <Stack.Protected guard={is(APP_ROUTES.changePassword)}>
          <Stack.Screen name="(onboarding)/change-password" />
        </Stack.Protected>
        <Stack.Protected guard={is(APP_ROUTES.dpdpConsent)}>
          <Stack.Screen name="(onboarding)/dpdp-consent" />
        </Stack.Protected>
        <Stack.Protected guard={is(APP_ROUTES.locationPermission)}>
          <Stack.Screen name="(onboarding)/location-permission" />
        </Stack.Protected>
        <Stack.Protected guard={is(APP_ROUTES.batteryGuide)}>
          <Stack.Screen name="(onboarding)/battery-guide" />
        </Stack.Protected>
        <Stack.Protected guard={is(APP_ROUTES.mrHome)}>
          <Stack.Screen name="(mr)" />
        </Stack.Protected>
        <Stack.Protected guard={is(APP_ROUTES.asmHome)}>
          <Stack.Screen name="(asm)" />
        </Stack.Protected>
      </Stack>
      {route === APP_ROUTES.loading ? <BrandSplash /> : null}
      <ScreenSecurity />
      <PrivacyCurtain />
    </View>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <ToastProvider>
            <StatusBar style="dark" />
            <RootNavigator />
          </ToastProvider>
        </SessionProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
});
