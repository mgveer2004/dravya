import * as Location from "expo-location";
import type { GpsFix } from "./gps-pin";

/** How long to keep listening for a tighter fix before giving up and reporting the best one seen. */
export const PIN_CAPTURE_TIMEOUT_MS = 12_000;

const toFix = (position: Location.LocationObject): GpsFix => ({
  latitude: position.coords.latitude,
  longitude: position.coords.longitude,
  accuracy: position.coords.accuracy,
  timestamp: position.timestamp,
  mocked: position.mocked === true,
});

/**
 * Reads LIVE GPS (never a cached / last-known fix) and returns as soon as a fix is at or under `targetAccuracy`;
 * otherwise the most accurate fix seen within the timeout, so the caller can show the exact weak-signal message with
 * the real accuracy. Returns null when permission is denied or no fix arrived at all.
 */
export async function captureBestFix(targetAccuracy: number, timeoutMs: number = PIN_CAPTURE_TIMEOUT_MS): Promise<GpsFix | null> {
  let permission = await Location.getForegroundPermissionsAsync();
  if (!permission.granted) permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) return null;

  return new Promise<GpsFix | null>((resolve) => {
    let best: GpsFix | null = null;
    let finished = false;
    let subscription: Location.LocationSubscription | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (fix: GpsFix | null) => {
      if (finished) return;
      finished = true;
      if (timer !== null) clearTimeout(timer);
      subscription?.remove();
      resolve(fix);
    };

    timer = setTimeout(() => finish(best), timeoutMs);

    Location.watchPositionAsync({ accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0 }, (position) => {
      const fix = toFix(position);
      if (best === null || (fix.accuracy ?? Infinity) < (best.accuracy ?? Infinity)) best = fix;
      if (fix.accuracy !== null && fix.accuracy <= targetAccuracy) finish(fix);
    })
      .then((sub) => {
        if (finished) sub.remove();
        else subscription = sub;
      })
      .catch(() => finish(best));
  });
}
