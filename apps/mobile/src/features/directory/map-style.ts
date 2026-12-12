/**
 * Google Maps JSON style for the Territory Map: every third-party business, clinic, attraction, place of worship, school,
 * sports complex and transit marker is hidden, so only Area / neighborhood names, roads and Dravya's own pins remain.
 * Pure data (no native import) so it is unit-tested in Node.
 */
export type MapStyleRule = {
  featureType?: string;
  elementType?: string;
  stylers: Record<string, string | number>[];
};

const hide = (featureType: string, elementType?: string): MapStyleRule => ({
  featureType,
  ...(elementType ? { elementType } : {}),
  stylers: [{ visibility: "off" }],
});

/** Feature types whose markers and labels are switched off. */
export const HIDDEN_FEATURE_TYPES = [
  "poi.business",
  "poi.medical",
  "poi.attraction",
  "poi.place_of_worship",
  "poi.school",
  "poi.sports_complex",
  "transit",
] as const;

export const DRAVYA_CLEAN_MAP_STYLE: readonly MapStyleRule[] = [
  ...HIDDEN_FEATURE_TYPES.map((feature) => hide(feature)),
  // Neighborhood and locality names stay readable (these are the area names MRs navigate by).
  { featureType: "administrative.neighborhood", elementType: "labels.text.fill", stylers: [{ visibility: "on" }, { color: "#5E6573" }] },
  { featureType: "administrative.locality", elementType: "labels.text.fill", stylers: [{ visibility: "on" }, { color: "#1C1E26" }] },
  // Roads stay legible on a calm warm-grey base.
  { featureType: "road", elementType: "geometry", stylers: [{ visibility: "on" }, { color: "#FFFFFF" }] },
  { featureType: "road", elementType: "geometry.stroke", stylers: [{ visibility: "on" }, { color: "#E8EBF0" }] },
  { featureType: "road", elementType: "labels.text.fill", stylers: [{ visibility: "on" }, { color: "#8D95A5" }] },
  { featureType: "road", elementType: "labels.icon", stylers: [{ visibility: "off" }] },
  { featureType: "landscape", elementType: "geometry", stylers: [{ visibility: "on" }, { color: "#F3F4F6" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#DCE6F2" }] },
];
