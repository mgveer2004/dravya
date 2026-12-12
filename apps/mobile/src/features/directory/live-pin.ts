import type { GeoPoint } from "@dravya/shared";
import type { VerifiedPin } from "./gps-pin";

/**
 * Direct live GPS pin drop (no dragging): the <= 20 m fix the MR locked IS the facility pin. The same fix is sent as
 * both the pin and the GPS anchor, so the server's zero-offset check always holds. A wrong-looking pin is fixed by
 * walking closer to the entrance and re-locking, never by moving it on the map.
 */

export type LivePinFields = {
  latitude: number;
  longitude: number;
  pin_accuracy_meters: number;
  pin_captured_at?: string;
  gps_anchor_lat: number;
  gps_anchor_lng: number;
  gps_accuracy_meters: number;
};

export function livePinFields(pin: VerifiedPin): LivePinFields {
  return {
    latitude: pin.latitude,
    longitude: pin.longitude,
    pin_accuracy_meters: pin.accuracyMeters,
    ...(pin.capturedAt ? { pin_captured_at: pin.capturedAt } : {}),
    gps_anchor_lat: pin.latitude,
    gps_anchor_lng: pin.longitude,
    gps_accuracy_meters: pin.accuracyMeters,
  };
}

/** `GPS Verified · 8m` (whole metres). */
export const verifiedPinLabel = (pin: Pick<VerifiedPin, "accuracyMeters">): string => `GPS Verified · ${Math.round(pin.accuracyMeters)}m`;

/** Building-level framing (about 130 m across): the roof under the pin and the landmarks next to it are recognisable. */
export const PREVIEW_DELTA = 0.0012;

export type MapRegion = { latitude: number; longitude: number; latitudeDelta: number; longitudeDelta: number };

/** Read-only preview viewport centred on the locked pin. */
export function previewRegion(point: GeoPoint): MapRegion {
  return { latitude: point.latitude, longitude: point.longitude, latitudeDelta: PREVIEW_DELTA, longitudeDelta: PREVIEW_DELTA };
}

/** The preview opens on satellite imagery with street and building labels; `Map` switches to full Google road tiles. */
export type PreviewMapType = "hybrid" | "standard";
export const DEFAULT_PREVIEW_MAP_TYPE: PreviewMapType = "hybrid";
export const PREVIEW_MAP_TYPE_OPTIONS: readonly { value: PreviewMapType; label: string }[] = [
  { value: "hybrid", label: "Satellite" },
  { value: "standard", label: "Map" },
];
