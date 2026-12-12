/**
 * Which tile provider the Territory Map uses. Google Maps is used strictly to draw tiles and Dravya's pins: all
 * distances, geofences and proximity checks run on-device from raw GPS fixes, and nothing is ever geocoded (TRD §3.6).
 *
 * The custom clean style (`DRAVYA_CLEAN_MAP_STYLE`) only applies to Google tiles. Android has no non-Google provider and
 * the Maps SDK throws "API key not found" when a MapView mounts without a key, so an Android build prebuilt without
 * `GOOGLE_MAPS_API_KEY` reports the map as unavailable instead. iOS falls back to Apple Maps unless a Google iOS key
 * was configured.
 *
 * `provider` carries the literal values of react-native-maps' `PROVIDER_GOOGLE` (`"google"`) / `PROVIDER_DEFAULT`
 * (`undefined`) so this module stays free of native imports and runs in plain Node unit tests.
 */
export type MapProviderChoice = { available: true; provider: "google" | undefined } | { available: false };

export type GoogleMapsKeysConfigured = { android: boolean; ios: boolean };

export function resolveMapProvider(os: string, configured: GoogleMapsKeysConfigured): MapProviderChoice {
  if (os === "android") return configured.android ? { available: true, provider: "google" } : { available: false };
  return { available: true, provider: configured.ios ? "google" : undefined };
}
