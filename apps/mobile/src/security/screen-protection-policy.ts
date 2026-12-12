/**
 * Pure policy for when screen-capture blocking is applied (no Expo/React imports, unit-testable under Node).
 *
 * Local development (`__DEV__ === true`) bypasses blocking so engineers can take screenshots and screen recordings.
 * Any non-dev build (`__DEV__ === false`: preview, production) enforces protection whenever it is requested.
 */
export type ScreenProtectionMode =
  /** Block capture (FLAG_SECURE / iOS capture prevention). */
  | "enforce"
  /** Capture explicitly allowed (dev bypass): also clears the cold-start native FLAG_SECURE. */
  | "dev-bypass"
  /** Protection not requested by the caller. */
  | "off";

export function resolveScreenProtectionMode(enabled: boolean, isDev: boolean): ScreenProtectionMode {
  if (!enabled) return "off";
  return isDev ? "dev-bypass" : "enforce";
}
