/**
 * Pure guard around the `expo-screen-capture` native calls (no Expo import, so it is unit-testable under Node).
 *
 * Why it exists: `usePreventScreenCapture` cleans up with an un-awaited `allowScreenCaptureAsync()`. On sign-out,
 * unmount or Android Activity backgrounding the native module rejects with "The current activity is no longer
 * available", which surfaced as an uncaught promise rejection. The FLAG_SECURE window flag is also applied natively by
 * the `with-android-flag-secure` config plugin from cold start, so a rejected JS-side toggle never weakens protection.
 */

export type ScreenCaptureApi = {
  prevent: (key: string) => Promise<void>;
  allow: (key: string) => Promise<void>;
};

const ACTIVITY_UNAVAILABLE = /activity is no longer available/i;

/** True for the benign Android lifecycle rejection ("The current activity is no longer available"). */
export function isActivityUnavailableError(error: unknown): boolean {
  if (error instanceof Error) return ACTIVITY_UNAVAILABLE.test(error.message);
  if (typeof error === "string") return ACTIVITY_UNAVAILABLE.test(error);
  if (typeof error === "object" && error !== null && "message" in error) {
    return ACTIVITY_UNAVAILABLE.test(String((error as { message: unknown }).message));
  }
  return false;
}

export type ScreenProtection = {
  /** Turns protection on. Never throws or rejects. */
  enable: () => Promise<void>;
  /** Turns protection off (cleanup). Never throws or rejects. */
  disable: () => Promise<void>;
};

/**
 * Wraps prevent/allow in try/catch. "Activity no longer available" is silently ignored; any other failure is reported
 * to `onUnexpectedError` (default: ignore) but still never becomes an unhandled rejection.
 */
export function createScreenProtection(
  api: ScreenCaptureApi,
  key: string,
  onUnexpectedError: (error: unknown) => void = () => undefined,
): ScreenProtection {
  const run = async (call: (k: string) => Promise<void>): Promise<void> => {
    try {
      await call(key);
    } catch (error) {
      if (!isActivityUnavailableError(error)) onUnexpectedError(error);
    }
  };
  return {
    enable: () => run(api.prevent),
    disable: () => run(api.allow),
  };
}
