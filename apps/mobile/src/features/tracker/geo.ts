import { geoDistanceMeters } from "@dravya/shared";
import type { LatLng, LocationPing, TrackerPin } from "./types";

export const isValidFix = (ping: LocationPing): boolean =>
  Number.isFinite(ping.lat) &&
  Number.isFinite(ping.lng) &&
  Math.abs(ping.lat) <= 90 &&
  Math.abs(ping.lng) <= 180 &&
  Number.isFinite(ping.accuracyM) &&
  ping.accuracyM >= 0 &&
  Number.isFinite(ping.timestampMs) &&
  Number.isFinite(ping.monotonicMs);

export const distanceM = (a: LatLng, b: LatLng): number =>
  geoDistanceMeters({ latitude: a.lat, longitude: a.lng }, { latitude: b.lat, longitude: b.lng });

/** Haversine metres from the fix to the pin; null when the pin has no coordinates. */
export const distanceToPinM = (fix: LatLng, pin: TrackerPin): number | null => (pin.location ? distanceM(fix, pin.location) : null);
