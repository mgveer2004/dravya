import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * Dynamic Expo config wrapping `app.json` (Expo passes the static file as `config`).
 *
 * Only the react-native-maps plugin is added here, so the Google Maps keys come from `apps/mobile/.env` (loaded by the
 * Expo CLI before this file is evaluated) at native prebuild time and are never committed. Google Maps is used purely
 * to draw the territory map and pins: geofencing, distances and proximity are computed on-device from raw GPS fixes
 * (TRD §3.6), and no address geocoding is ever done with it.
 *
 * Native folders are generated and git-ignored: after changing a key run `npx expo prebuild --platform android`
 * (or `--clean`) so the manifest is regenerated, then `npx expo run:android`.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const androidGoogleMapsApiKey = process.env.GOOGLE_MAPS_API_KEY?.trim() ?? "";
  const iosGoogleMapsApiKey = process.env.GOOGLE_MAPS_IOS_API_KEY?.trim() ?? "";

  return {
    ...config,
    name: config.name ?? "Dravya",
    slug: config.slug ?? "dravya",
    plugins: [
      ...(config.plugins ?? []),
      ["react-native-maps", { androidGoogleMapsApiKey, iosGoogleMapsApiKey }],
    ],
    extra: {
      ...config.extra,
      /** Booleans only (never the keys): the map renders only when the native key for the platform was baked in. */
      googleMapsAndroidConfigured: androidGoogleMapsApiKey !== "",
      googleMapsIosConfigured: iosGoogleMapsApiKey !== "",
    },
  };
};
