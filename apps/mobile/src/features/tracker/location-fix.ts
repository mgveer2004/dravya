import type { ClockTick, LocationPing } from "./types";

/** The fields of an expo-location LocationObject the tracker reads (structural, so this stays free of native imports). */
export type RawLocation = {
  coords: { latitude: number; longitude: number; accuracy: number | null };
  timestamp: number;
  mocked?: boolean;
};

/**
 * Converts one OS fix into a tracker ping. `receipt` is the device clock when the delivery arrived; a fix the OS
 * batched or deferred is placed earlier on the monotonic timeline by its age, so dwell and alert clocks measure the
 * real gap between batched fixes. An unknown accuracy becomes Infinity, which the engine rejects as invalid.
 */
export function toLocationPing(location: RawLocation, receipt: ClockTick): LocationPing {
  const ageMs = Math.max(0, receipt.timestampMs - location.timestamp);
  return {
    lat: location.coords.latitude,
    lng: location.coords.longitude,
    accuracyM: location.coords.accuracy ?? Number.POSITIVE_INFINITY,
    mocked: location.mocked === true,
    timestampMs: location.timestamp,
    monotonicMs: receipt.monotonicMs - ageMs,
  };
}
