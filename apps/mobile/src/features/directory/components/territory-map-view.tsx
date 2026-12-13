import Ionicons from "@expo/vector-icons/Ionicons";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import * as Location from "expo-location";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import MapView, { Marker, type Region } from "react-native-maps";
import { colors, fontScale, radii, shadows, spacing, touchTarget, typography } from "../../../theme/tokens";
import { mapPinLabel, showNameLabels } from "../map-labels";
import { DEFAULT_MAP_LAYER, mapStyleFor, type MapLayer } from "../map-layer";
import { computeMapRegion, PIN_COLORS, type MapPin } from "../map-pins";
import { EntityIconBadge } from "./entity-icons";
import { MAP_CHOICE } from "./map-choice";
import { MapLayerToggle } from "./map-layer-toggle";

type Props = {
  pins: readonly MapPin[];
  onViewProfile: (target: MapPin["target"]) => void;
  /** Shown when no pin passes the filters (defaults to the "nothing added yet" copy). */
  emptyMessage?: string;
};

/** Balanced breathing room around the pins; the bottom is larger so the preview card never covers a pin. */
const FIT_PADDING = { top: 90, right: 56, bottom: 110, left: 56 };

const PIN_ICON: Record<MapPin["kind"], keyof typeof MaterialCommunityIcons.glyphMap> = {
  FRONT_DOOR: "stethoscope",
  MAIN_GATE: "hospital-building",
  CHEMIST: "storefront",
};

/**
 * Territory Map: hybrid satellite by default (Standard switches to the clean road style with third-party businesses
 * hidden), free rotation and tilt, and Dravya's colour-coded pins with name pills once zoomed in enough to read them.
 * Google Maps draws tiles and pins only; no geofencing, distance or geocoding ever runs through it (TRD §3.6).
 */
export function TerritoryMapView(props: Props) {
  if (!MAP_CHOICE.available) return <MapUnavailable />;
  return <ConfiguredMap {...props} provider={MAP_CHOICE.provider} />;
}

function MapUnavailable() {
  return (
    <View style={[styles.container, styles.unavailable]}>
      <Ionicons name="map-outline" size={28} color={colors.textMuted} />
      <Text style={styles.unavailableTitle}>Map is not set up in this build</Text>
      <Text style={styles.unavailableBody}>Switch back to the list to see your directory. Ask your admin for an updated app.</Text>
    </View>
  );
}

function ConfiguredMap({ pins, onViewProfile, emptyMessage, provider }: Props & { provider: "google" | undefined }) {
  const mapRef = useRef<MapView>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deviceCenter, setDeviceCenter] = useState<{ latitude: number; longitude: number } | null>(null);

  // Fallback camera only: last known device fix when there are no pins yet (never required, never geocoded).
  useEffect(() => {
    if (pins.length > 0) return;
    let cancelled = false;
    void Location.getLastKnownPositionAsync()
      .then((fix) => {
        if (!cancelled && fix) setDeviceCenter({ latitude: fix.coords.latitude, longitude: fix.coords.longitude });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [pins.length]);

  const region = useMemo(() => computeMapRegion(pins, deviceCenter), [pins, deviceCenter]);
  const selected = useMemo(() => pins.find((pin) => pin.id === selectedId) ?? null, [pins, selectedId]);
  const hasPending = pins.some((pin) => pin.pending);
  const [layer, setLayer] = useState<MapLayer>(DEFAULT_MAP_LAYER);
  const mapStyle = useMemo(() => mapStyleFor(layer), [layer]);
  const [latitudeDelta, setLatitudeDelta] = useState(region.latitudeDelta);
  const labelled = showNameLabels(latitudeDelta, pins.length);
  const onRegionChangeComplete = useCallback((next: Region) => setLatitudeDelta(next.latitudeDelta), []);

  // The camera follows the filtered pin set (Area, search, entity type, chip): a selection whose pin was filtered away
  // resolves to null above, and the map smoothly re-fits whenever the set of visible pins changes.
  const pinSignature = useMemo(() => pins.map((pin) => pin.id).join("|"), [pins]);
  const refit = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    if (pins.length >= 2) {
      map.fitToCoordinates(
        pins.map((pin) => ({ latitude: pin.latitude, longitude: pin.longitude })),
        { edgePadding: FIT_PADDING, animated: true },
      );
    } else {
      map.animateToRegion(region, 450);
    }
    // `pins` / `region` change identity on every parent render; the signature is the real trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinSignature, region]);

  useEffect(() => {
    refit();
  }, [refit]);

  const recenter = useCallback(() => {
    setSelectedId(null);
    refit();
  }, [refit]);

  return (
    <View style={styles.container}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        provider={provider}
        mapType={layer}
        customMapStyle={mapStyle}
        initialRegion={region}
        onRegionChangeComplete={onRegionChangeComplete}
        showsUserLocation
        showsMyLocationButton={false}
        showsCompass
        showsPointsOfInterests={false}
        showsBuildings={false}
        showsTraffic={false}
        showsIndoors={false}
        toolbarEnabled={false}
        scrollEnabled
        zoomEnabled
        rotateEnabled
        pitchEnabled
        onPress={() => setSelectedId(null)}
        accessibilityLabel="Territory map"
      >
        {pins.map((pin) => (
          <PinMarker key={pin.id} pin={pin} selected={pin.id === selectedId} labelled={labelled} onPress={() => setSelectedId(pin.id)} />
        ))}
      </MapView>

      <View style={styles.topBar} pointerEvents="box-none">
        <View style={styles.legend} pointerEvents="none">
          <LegendItem color={PIN_COLORS.FRONT_DOOR} label="Doctor" />
          <LegendItem color={PIN_COLORS.MAIN_GATE} label="Hospital" />
          <LegendItem color={PIN_COLORS.CHEMIST} label="Chemist" />
          {hasPending ? <LegendItem color={PIN_COLORS.PENDING} label="Pending" /> : null}
        </View>
        <View style={styles.controls} pointerEvents="box-none">
          <Pressable accessibilityRole="button" accessibilityLabel="Re-center map" onPress={recenter} style={styles.recenter}>
            <Ionicons name="locate-outline" size={22} color={colors.field.primary} />
          </Pressable>
          <MapLayerToggle layer={layer} onChange={setLayer} />
        </View>
      </View>

      {pins.length === 0 ? (
        <View style={styles.empty} pointerEvents="none">
          <Text style={styles.emptyText}>{emptyMessage ?? "No pins to show yet. Entities you add appear here."}</Text>
        </View>
      ) : null}

      {selected ? (
        <PreviewCard pin={selected} onViewProfile={onViewProfile} bottom={spacing.sm} />
      ) : null}
    </View>
  );
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={styles.legendLabel}>{label}</Text>
    </View>
  );
}

/** Colour-coded pin with its name pill. The marker bitmap only re-renders briefly after mount / selection / label changes. */
function PinMarker({ pin, selected, labelled, onPress }: { pin: MapPin; selected: boolean; labelled: boolean; onPress: () => void }) {
  const showName = labelled || selected;
  const renderKey = `${selected}|${showName}|${pin.color}|${pin.doctorCount}|${pin.title}`;
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const tracking = settledKey !== renderKey;
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(renderKey), 400);
    return () => clearTimeout(timer);
  }, [renderKey]);

  return (
    <Marker
      coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
      onPress={onPress}
      tracksViewChanges={tracking}
      anchor={{ x: 0.5, y: 1 }}
      zIndex={selected ? 10 : 1}
      accessibilityLabel={`${pin.title}, ${pin.subtitle}`}
    >
      <View style={styles.pinWrap}>
        {showName ? (
          <View style={[styles.namePill, { borderColor: selected ? colors.field.primary : pin.color }]}>
            <MaterialCommunityIcons name={PIN_ICON[pin.kind]} size={12} color={pin.color} />
            <Text style={styles.nameText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {mapPinLabel(pin)}
            </Text>
          </View>
        ) : null}
        <View style={[styles.pinHead, { backgroundColor: pin.color }, selected && styles.pinHeadSelected]}>
          <MaterialCommunityIcons name={PIN_ICON[pin.kind]} size={selected ? 18 : 15} color={colors.textInverse} />
          {pin.doctorCount > 1 ? (
            <View style={styles.pinCount}>
              <Text style={styles.pinCountText}>{pin.doctorCount}</Text>
            </View>
          ) : null}
        </View>
        <View style={[styles.pinTip, { borderTopColor: pin.color }]} />
      </View>
    </Marker>
  );
}

function PreviewCard({ pin, onViewProfile, bottom }: { pin: MapPin; onViewProfile: Props["onViewProfile"]; bottom: number }) {
  const [slide] = useState(() => new Animated.Value(0));
  useEffect(() => {
    slide.setValue(0);
    Animated.timing(slide, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [pin.id, slide]);

  return (
    <Animated.View
      style={[
        styles.preview,
        { bottom, opacity: slide, transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [40, 0] }) }] },
      ]}
    >
      <View style={styles.previewHeader}>
        <EntityIconBadge kind={pin.kind === "CHEMIST" ? "chemist" : "doctor"} size="md" />
        <Text style={styles.previewTitle} numberOfLines={2}>
          {pin.title}
        </Text>
      </View>
      {pin.subtitle ? (
        <Text style={styles.previewSub} numberOfLines={2}>
          {pin.subtitle}
        </Text>
      ) : null}
      <Text style={styles.previewPlace} numberOfLines={1}>
        {pin.place}
      </Text>
      {pin.linkedLabel ? (
        <View style={styles.previewLink}>
          <Ionicons name="link-outline" size={14} color={colors.goldText} />
          <Text style={styles.previewLinkText} numberOfLines={1}>
            {pin.linkedLabel}
          </Text>
        </View>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`View profile, ${pin.title}`}
        onPress={() => onViewProfile(pin.target)}
        style={({ pressed }) => [styles.previewButton, pressed && { opacity: 0.9 }]}
      >
        <Text style={styles.previewButtonText}>View Profile →</Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, borderRadius: radii.lg, overflow: "hidden", borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceMuted },
  unavailable: { alignItems: "center", justifyContent: "center", gap: spacing.xs, padding: spacing.lg },
  unavailableTitle: { ...typography.heading, color: colors.text, textAlign: "center" },
  unavailableBody: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  topBar: {
    position: "absolute",
    top: spacing.sm,
    left: spacing.sm,
    right: spacing.sm,
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.xs,
  },
  legend: {
    flexShrink: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: spacing.sm,
    rowGap: spacing.xxs,
    minHeight: 40,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.card,
  },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  legendDot: { width: 9, height: 9, borderRadius: 5 },
  legendLabel: { ...typography.label, color: colors.text },
  controls: { gap: spacing.xs },
  recenter: {
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.field.controlBorder,
    ...shadows.floating,
  },
  empty: { position: "absolute", left: spacing.lg, right: spacing.lg, bottom: spacing.xl, alignItems: "center" },
  emptyText: {
    ...typography.caption,
    color: colors.textSecondary,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.md,
    overflow: "hidden",
  },
  pinWrap: { alignItems: "center", padding: 2 },
  namePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    maxWidth: 160,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginBottom: 3,
    borderRadius: radii.pill,
    borderWidth: 1,
    backgroundColor: colors.field.mapPill,
  },
  nameText: { ...typography.micro, color: colors.text, flexShrink: 1 },
  pinHead: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: colors.surface,
  },
  pinHeadSelected: { width: 38, height: 38, borderRadius: 19, borderWidth: 3 },
  pinTip: {
    marginTop: -2,
    width: 0,
    height: 0,
    borderLeftWidth: 6,
    borderRightWidth: 6,
    borderTopWidth: 8,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
  },
  pinCount: {
    position: "absolute",
    top: -6,
    right: -8,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 3,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.action,
  },
  pinCountText: { fontSize: 10, lineHeight: 12, fontWeight: "700", color: colors.textInverse },
  preview: {
    position: "absolute",
    left: spacing.sm,
    right: spacing.sm,
    gap: spacing.xxs,
    padding: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.modal,
  },
  previewHeader: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  previewTitle: { flex: 1, ...typography.heading, color: colors.text },
  previewSub: { ...typography.body, color: colors.textSecondary },
  previewPlace: { ...typography.caption, color: colors.textMuted },
  previewLink: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  previewLinkText: { ...typography.label, color: colors.goldText, flex: 1 },
  previewButton: {
    marginTop: spacing.xs,
    height: 44,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.action,
  },
  previewButtonText: { ...typography.button, color: colors.onAction },
});
