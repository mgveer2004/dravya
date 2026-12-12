import * as ScreenCapture from "expo-screen-capture";
import { useEffect } from "react";
import { createScreenProtection } from "./screen-capture-guard";
import { resolveScreenProtectionMode } from "./screen-protection-policy";

const api = {
  prevent: (key: string) => ScreenCapture.preventScreenCaptureAsync(key),
  allow: (key: string) => ScreenCapture.allowScreenCaptureAsync(key),
};

/**
 * Drop-in replacement for `usePreventScreenCapture` whose enable/cleanup calls can never reject unhandled.
 * While `enabled` is true, capture is blocked (Android FLAG_SECURE / iOS capture prevention).
 *
 * In local development (`isDev`, defaulting to `__DEV__`) blocking is bypassed so screenshots work, and the
 * cold-start native FLAG_SECURE is cleared. When `isDev` is false protection is strictly enforced.
 */
export function useSafeScreenProtection(enabled: boolean, key = "default", isDev: boolean = __DEV__): void {
  const mode = resolveScreenProtectionMode(enabled, isDev);

  useEffect(() => {
    if (mode === "off") return;
    const protection = createScreenProtection(api, key);
    if (mode === "dev-bypass") {
      void protection.disable();
      return;
    }
    void protection.enable();
    return () => {
      void protection.disable();
    };
  }, [mode, key]);
}
