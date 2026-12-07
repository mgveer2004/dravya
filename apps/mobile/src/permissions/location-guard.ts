import * as Location from "expo-location";

export type AlwaysOnLocationStatus = {
  servicesEnabled: boolean;
  foregroundGranted: boolean;
  backgroundGranted: boolean;
  /** False once the OS will no longer show the prompt (permanently denied / "Don't ask again"). */
  canAskForeground: boolean;
  canAskBackground: boolean;
  /** Foreground + background granted and Location Services on. */
  ready: boolean;
};

export type AlwaysOnLocationBlocker =
  | "SERVICES_DISABLED"
  | "FOREGROUND_DENIED"
  | "FOREGROUND_BLOCKED"
  | "BACKGROUND_DENIED"
  | "BACKGROUND_BLOCKED";

const toStatus = (
  servicesEnabled: boolean,
  fg: Location.LocationPermissionResponse,
  bg: Location.LocationPermissionResponse | null,
): AlwaysOnLocationStatus => {
  const foregroundGranted = fg.granted;
  const backgroundGranted = bg?.granted ?? false;
  return {
    servicesEnabled,
    foregroundGranted,
    backgroundGranted,
    canAskForeground: fg.canAskAgain,
    canAskBackground: bg?.canAskAgain ?? true,
    ready: servicesEnabled && foregroundGranted && backgroundGranted,
  };
};

/** Reads the current state without prompting. */
export async function checkAlwaysOnLocationStatus(): Promise<AlwaysOnLocationStatus> {
  const [servicesEnabled, fg] = await Promise.all([Location.hasServicesEnabledAsync(), Location.getForegroundPermissionsAsync()]);
  const bg = fg.granted ? await Location.getBackgroundPermissionsAsync() : null;
  return toStatus(servicesEnabled, fg, bg);
}

/**
 * Reusable runtime guard (onboarding, Start Route, Joint Visit). Android 11+ and iOS require the two-step order:
 * foreground first, and only once it is granted, background ("Allow all the time" / "Always").
 */
export async function ensureAlwaysOnLocation(): Promise<AlwaysOnLocationStatus> {
  const servicesEnabled = await Location.hasServicesEnabledAsync();

  let fg = await Location.getForegroundPermissionsAsync();
  if (!fg.granted && fg.canAskAgain) fg = await Location.requestForegroundPermissionsAsync();
  if (!fg.granted) return toStatus(servicesEnabled, fg, null);

  let bg = await Location.getBackgroundPermissionsAsync();
  if (!bg.granted && bg.canAskAgain) bg = await Location.requestBackgroundPermissionsAsync();
  return toStatus(servicesEnabled, fg, bg);
}

export function getAlwaysOnLocationBlocker(status: AlwaysOnLocationStatus): AlwaysOnLocationBlocker | null {
  if (!status.foregroundGranted) return status.canAskForeground ? "FOREGROUND_DENIED" : "FOREGROUND_BLOCKED";
  if (!status.backgroundGranted) return status.canAskBackground ? "BACKGROUND_DENIED" : "BACKGROUND_BLOCKED";
  if (!status.servicesEnabled) return "SERVICES_DISABLED";
  return null;
}
