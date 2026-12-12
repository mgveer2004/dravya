import { INDIA_LATITUDE_RANGE, INDIA_LONGITUDE_RANGE } from "@dravya/shared";

/** Master Guide §4: a pin is saved only with a live GPS fix of 20 m or better. */
export const MAX_PIN_ACCURACY_METERS = 20;

export type GpsFix = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  /** Device time of the fix (epoch ms), sent as `pin_captured_at`. */
  timestamp?: number;
  /** Android reports fixes from a mock-location provider. */
  mocked?: boolean;
};

/** `capturedAt` is absent for a pin borrowed from an existing Main Gate facility (the server keeps its own stamp). */
export type VerifiedPin = { latitude: number; longitude: number; accuracyMeters: number; capturedAt?: string };

export type PinCheck =
  | { ok: true; pin: VerifiedPin; label: string }
  | { ok: false; reason: "UNAVAILABLE" | "TOO_WEAK" | "OUT_OF_RANGE" | "MOCKED"; message: string };

/** The exact blocking copy from the spec (§4 "Save Pin accuracy"). `accuracy` null renders as "unknown". */
export function weakSignalMessage(accuracy: number | null): string {
  const shown = accuracy === null || !Number.isFinite(accuracy) ? "unknown" : `${Math.round(accuracy)}m`;
  return `GPS signal too weak (Accuracy: ${shown}). To prevent future visit check-in errors, please step outside, move closer to a doorway, window, or open area with a clear view of the sky, and try again.`;
}

const withinIndia = (fix: GpsFix): boolean =>
  fix.latitude >= INDIA_LATITUDE_RANGE.min &&
  fix.latitude <= INDIA_LATITUDE_RANGE.max &&
  fix.longitude >= INDIA_LONGITUDE_RANGE.min &&
  fix.longitude <= INDIA_LONGITUDE_RANGE.max;

/**
 * Decides whether a live fix may be locked as a pin. Accuracy `<= 20` passes (the boundary itself is accepted);
 * anything worse, missing or non-finite blocks the save. A fix outside India is rejected too: the API would 400 it
 * and it almost always means a stale / mocked location.
 */
export function evaluatePinFix(fix: GpsFix | null): PinCheck {
  if (fix === null || !Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude)) {
    return { ok: false, reason: "UNAVAILABLE", message: "We could not read your location. Turn Location on, then try again." };
  }
  if (fix.mocked === true) {
    return { ok: false, reason: "MOCKED", message: "A mock-location app is active. Turn it off, then tap Save Pin again." };
  }
  if (fix.accuracy === null || !Number.isFinite(fix.accuracy) || fix.accuracy < 0 || fix.accuracy > MAX_PIN_ACCURACY_METERS) {
    return { ok: false, reason: "TOO_WEAK", message: weakSignalMessage(fix.accuracy) };
  }
  if (!withinIndia(fix)) {
    return {
      ok: false,
      reason: "OUT_OF_RANGE",
      message: "This location is outside India, so it cannot be saved as a pin. Check that Location is not mocked and try again.",
    };
  }
  const accuracyMeters = Math.round(fix.accuracy * 10) / 10;
  const capturedAt = fix.timestamp !== undefined && Number.isFinite(fix.timestamp) ? new Date(fix.timestamp).toISOString() : undefined;
  return {
    ok: true,
    pin: { latitude: fix.latitude, longitude: fix.longitude, accuracyMeters, ...(capturedAt ? { capturedAt } : {}) },
    label: `GPS Verified · ${Math.round(fix.accuracy)}m`,
  };
}
