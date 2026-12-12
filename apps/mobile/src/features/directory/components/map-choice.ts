import Constants from "expo-constants";
import { Platform } from "react-native";
import { resolveMapProvider } from "../map-config";
import { DRAVYA_CLEAN_MAP_STYLE } from "../map-style";

const mapsExtra = Constants.expoConfig?.extra as { googleMapsAndroidConfigured?: boolean; googleMapsIosConfigured?: boolean } | undefined;

/** Tile provider for every directory MapView (Territory Map and the read-only Add Doctor / Add Chemist live pin preview). */
export const MAP_CHOICE = resolveMapProvider(Platform.OS, {
  android: mapsExtra?.googleMapsAndroidConfigured === true,
  ios: mapsExtra?.googleMapsIosConfigured === true,
});

/** react-native-maps wants a mutable array; the shared style stays readonly. */
export const MAP_STYLE = [...DRAVYA_CLEAN_MAP_STYLE];
