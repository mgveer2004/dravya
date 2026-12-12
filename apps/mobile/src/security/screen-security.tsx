import { BlurView } from "expo-blur";
import { usePathname } from "expo-router";
import * as ScreenCapture from "expo-screen-capture";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform, StyleSheet, Text, View, type AppStateStatus } from "react-native";
import { DravyaLogo } from "../components/dravya-logo";
import { useToast } from "../components/toast";
import { useSession } from "../session/session-context";
import { colors, spacing, typography } from "../theme/tokens";
import { useSafeScreenProtection } from "./use-safe-screen-protection";

const CAPTURE_KEY = "dravya-global";

/**
 * Global screen DLP, mounted once in the root layout:
 * - Android: FLAG_SECURE for the whole app (also set natively on MainActivity from cold start).
 * - iOS: capture prevention, native App Switcher blur, and screenshot detection → DLP_INCIDENT via the outbox.
 */
export function ScreenSecurity() {
  useSafeScreenProtection(true, CAPTURE_KEY);
  const { actions } = useSession();
  const toast = useToast();
  const pathname = usePathname();
  const pathRef = useRef(pathname);
  useEffect(() => {
    pathRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    if (Platform.OS !== "ios") return;
    void ScreenCapture.enableAppSwitcherProtectionAsync(0.9).catch(() => undefined);
    return () => {
      void ScreenCapture.disableAppSwitcherProtectionAsync().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const sub = ScreenCapture.addScreenshotListener(() => {
      const screen = pathRef.current.replace(/^\//, "") || "home";
      actions
        .reportScreenshot(screen)
        .then((logged) =>
          toast.show(
            logged
              ? "Screenshot detected. Dravya data is confidential and this event has been logged."
              : "Screenshots of Dravya are not permitted.",
            "warning",
          ),
        )
        .catch(() => toast.show("Screenshots of Dravya are not permitted.", "warning"));
    });
    return () => sub.remove();
  }, [actions, toast]);

  return null;
}

/** Full-screen curtain while the app is inactive / backgrounded so OS snapshots never show screen data. */
export function PrivacyCurtain() {
  const [appState, setAppState] = useState<AppStateStatus | null | undefined | string>(AppState.currentState);

  useEffect(() => {
    const sub = AppState.addEventListener("change", setAppState);
    return () => sub.remove();
  }, []);

  if (appState !== "inactive" && appState !== "background") return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <BlurView intensity={100} tint="light" style={StyleSheet.absoluteFill} />
      <View style={styles.curtain}>
        <DravyaLogo size={56} halo />
        <Text style={styles.wordmark}>DRAVYA HEALTHCARE</Text>
        <Text style={styles.caption}>Content hidden for privacy</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  curtain: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.curtain,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
  },
  wordmark: { ...typography.heading, color: colors.text, letterSpacing: 0.6, marginTop: spacing.xs },
  caption: { ...typography.caption, color: colors.textSecondary },
});
