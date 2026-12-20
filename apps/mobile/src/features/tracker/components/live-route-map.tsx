import Ionicons from "@expo/vector-icons/Ionicons";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import MapView, { Circle, Marker } from "react-native-maps";
import { colors, fontScale, radii, shadows, spacing, touchTarget, typography } from "../../../theme/tokens";
import { MAP_CHOICE } from "../../directory/components/map-choice";
import { MapLayerToggle } from "../../directory/components/map-layer-toggle";
import { DEFAULT_MAP_LAYER, mapStyleFor, type MapLayer } from "../../directory/map-layer";
import { computeMapRegion } from "../../directory/map-pins";
import type { LatLng } from "../types";
import type { MapPinDescriptor, PillTone } from "../view-models";
import { PIN_ICON } from "./pin-icons";
import { PinPreviewCard } from "./pin-preview-card";

type Props = {
  /** False while the screen is still sliding in: a plain backdrop stands in for the native map until then. */
  ready: boolean;
  pins: readonly MapPinDescriptor[];
  focus: readonly LatLng[];
  userFix: LatLng | null;
  /** The camera re-fits whenever the active stop changes. */
  activeStopId: string | null;
  /** Height of the floating header (top) and of the collapsed bottom sheet (bottom) drawn over the map. */
  topInset: number;
  bottomInset: number;
  onGo: (stopId: string, label: string) => unknown;
  /** A pin was tapped (the screen collapses the sheet so the preview card shows). */
  onPinSelected?: () => void;
};

const FIT_PADDING = { top: 48, right: 64, bottom: 48, left: 48 };
const RECENTER_DELTA = 0.008;
const MARKER_SETTLE_MS = 500;

const toCoordinate = (point: LatLng) => ({ latitude: point.lat, longitude: point.lng });

/**
 * Live route map: hybrid satellite by default (Standard switches to the clean road style), free rotation and tilt, and
 * a readable name pill on every pin. Only the active stop's pins are drawn armed with the arrival circle. Drawing only:
 * the arrival, doorstep and leave checks all run in the tracker engine from raw GPS fixes.
 */
export const LiveRouteMap = memo(function LiveRouteMap(props: Props) {
  if (!MAP_CHOICE.available) return <MapUnavailable {...props} />;
  if (!props.ready) return <View style={styles.container} accessibilityLabel="Loading map" />;
  return <ConfiguredMap {...props} provider={MAP_CHOICE.provider} />;
});

function MapUnavailable({ topInset }: Props) {
  return (
    <View style={[styles.container, styles.unavailable, { paddingTop: topInset }]}>
      <Ionicons name="map-outline" size={28} color={colors.textMuted} />
      <Text style={styles.unavailableTitle}>Map is not set up in this build</Text>
      <Text style={styles.unavailableBody}>Arrival detection and visit checks keep working without it.</Text>
    </View>
  );
}

function ConfiguredMap({ pins, focus, userFix, activeStopId, topInset, bottomInset, onGo, onPinSelected, provider }: Props & { provider: "google" | undefined }) {
  const mapRef = useRef<MapView>(null);
  const [layer, setLayer] = useState<MapLayer>(DEFAULT_MAP_LAYER);
  // A selection belongs to the target it was made under: a new active stop clears the preview card.
  const [selection, setSelection] = useState<{ key: string; activeStopId: string | null } | null>(null);
  const selectedKey = selection?.activeStopId === activeStopId ? selection.key : null;
  const setSelectedKey = (key: string | null) => setSelection(key === null ? null : { key, activeStopId });
  const cameraPoints = useMemo(() => [...focus, ...(userFix ? [userFix] : [])].map(toCoordinate), [focus, userFix]);
  const [initialRegion] = useState(() => computeMapRegion(cameraPoints));
  const mapStyle = useMemo(() => mapStyleFor(layer), [layer]);
  const mapPadding = useMemo(() => ({ top: topInset, right: 0, bottom: bottomInset, left: 0 }), [topInset, bottomInset]);
  const armedPins = useMemo(() => pins.filter((pin): pin is MapPinDescriptor & { radiusM: number } => pin.radiusM !== null), [pins]);
  const selected = useMemo(() => pins.find((pin) => pin.key === selectedKey) ?? null, [pins, selectedKey]);

  const fit = useCallback(() => {
    const map = mapRef.current;
    if (!map || cameraPoints.length === 0) return;
    if (cameraPoints.length === 1) map.animateToRegion({ ...cameraPoints[0]!, latitudeDelta: RECENTER_DELTA, longitudeDelta: RECENTER_DELTA }, 450);
    else map.fitToCoordinates(cameraPoints, { edgePadding: FIT_PADDING, animated: true });
  }, [cameraPoints]);

  // Re-fit on a new active stop only: a fresh GPS fix must never yank the camera while the MR pans the map.
  const fitRef = useRef(fit);
  useEffect(() => {
    fitRef.current = fit;
  });
  useEffect(() => {
    fitRef.current();
  }, [activeStopId]);

  const recenter = useCallback(() => {
    if (!userFix) return fit();
    mapRef.current?.animateToRegion({ ...toCoordinate(userFix), latitudeDelta: RECENTER_DELTA, longitudeDelta: RECENTER_DELTA }, 450);
  }, [fit, userFix]);

  const select = useCallback(
    (key: string) => {
      setSelection({ key, activeStopId });
      onPinSelected?.();
    },
    [activeStopId, onPinSelected],
  );

  return (
    <View style={styles.container}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        provider={provider}
        mapType={layer}
        customMapStyle={mapStyle}
        mapPadding={mapPadding}
        initialRegion={initialRegion}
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
        onPress={() => setSelectedKey(null)}
        accessibilityLabel="Live route map"
      >
        {armedPins.map((pin) => (
          <Circle
            key={`circle:${pin.key}`}
            center={{ latitude: pin.latitude, longitude: pin.longitude }}
            radius={pin.radiusM}
            strokeColor={colors.geofenceStroke}
            strokeWidth={2}
            fillColor={colors.geofenceFill}
          />
        ))}
        {pins.map((pin) => (
          <StopPinMarker key={pin.key} pin={pin} selected={pin.key === selectedKey} onSelect={select} />
        ))}
      </MapView>

      <View style={[styles.controls, { top: topInset + spacing.xs }]} pointerEvents="box-none">
        <MapLayerToggle layer={layer} onChange={setLayer} />
        <MapControl icon="locate-outline" label="Recenter on Me" onPress={recenter} />
      </View>

      {selected ? <PinPreviewCard pin={selected} bottom={bottomInset + spacing.sm} onGo={onGo} onClose={() => setSelectedKey(null)} /> : null}
    </View>
  );
}

function MapControl({ icon, label, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.control, pressed && styles.pressed]}>
      <Ionicons name={icon} size={22} color={colors.field.primary} />
    </Pressable>
  );
}

type PinLook = { head: string; pill: string; pillBorder: string; text: string; tag: string | null; tagBg: string };

const COMPLETED_HEAD: Readonly<Record<PillTone, string>> = {
  success: colors.field.pinDone,
  danger: colors.status.error.fg,
  warning: colors.field.pinPlanned,
  neutral: colors.field.pinPlanned,
  brand: colors.field.pinPlanned,
  info: colors.field.pinPlanned,
};

function lookOf(pin: MapPinDescriptor): PinLook {
  switch (pin.category) {
    case "ACTIVE_ARMED":
      return { head: colors.field.primary, pill: colors.field.primary, pillBorder: colors.surface, text: colors.field.onPrimary, tag: null, tagBg: "transparent" };
    case "UPCOMING_PLANNED":
      return { head: colors.field.pinPlanned, pill: colors.field.mapPill, pillBorder: colors.borderInput, text: colors.text, tag: colors.textMuted, tagBg: colors.surfaceMuted };
    case "DIVERTED_REVISIT":
      return { head: colors.field.pinSkipped, pill: colors.field.mapPill, pillBorder: colors.field.pinSkipped, text: colors.text, tag: colors.field.pinSkipped, tagBg: colors.field.pinSkippedTint };
    case "COMPLETED":
      return { head: COMPLETED_HEAD[pin.tone], pill: colors.field.mapPill, pillBorder: colors.border, text: colors.textSecondary, tag: null, tagBg: "transparent" };
  }
}

type MarkerProps = { pin: MapPinDescriptor; selected: boolean; onSelect: (key: string) => void };

/** Only what the marker draws: a new GPS fix changes every pin's distance label, never its bitmap. */
const sameMarker = (a: MarkerProps, b: MarkerProps): boolean =>
  a.selected === b.selected &&
  a.onSelect === b.onSelect &&
  a.pin.key === b.pin.key &&
  a.pin.kind === b.pin.kind &&
  a.pin.category === b.pin.category &&
  a.pin.tone === b.pin.tone &&
  a.pin.label === b.pin.label &&
  a.pin.sublabel === b.pin.sublabel &&
  a.pin.latitude === b.pin.latitude &&
  a.pin.longitude === b.pin.longitude;

/** Name pill above a compact pin. The marker bitmap only re-renders briefly after mount or a look / selection change. */
const StopPinMarker = memo(function StopPinMarker({ pin, selected, onSelect }: MarkerProps) {
  const renderKey = `${pin.category}|${pin.tone}|${pin.label}|${selected}`;
  const [settledKey, setSettledKey] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(renderKey), MARKER_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [renderKey]);

  const active = pin.category === "ACTIVE_ARMED";
  const done = pin.category === "COMPLETED";
  const look = lookOf(pin);
  return (
    <Marker
      coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
      tracksViewChanges={settledKey !== renderKey}
      anchor={{ x: 0.5, y: 1 }}
      zIndex={selected ? 20 : active ? 10 : done ? 1 : 2}
      onPress={() => onSelect(pin.key)}
      accessibilityLabel={`${pin.label}, ${pin.sublabel}`}
    >
      <View style={styles.markerWrap}>
        <View style={[styles.namePill, done && styles.namePillDone, { backgroundColor: look.pill, borderColor: selected ? colors.goldFocus : look.pillBorder }]}>
          <Text style={[styles.nameText, done && styles.nameTextDone, { color: look.text }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {pin.label}
          </Text>
          {look.tag ? (
            <View style={[styles.tag, { backgroundColor: look.tagBg }]}>
              <Text style={[styles.tagText, { color: look.tag }]} maxFontSizeMultiplier={fontScale.header}>
                {pin.sublabel}
              </Text>
            </View>
          ) : null}
        </View>
        <View style={[done ? styles.headDone : active ? styles.headActive : styles.head, { backgroundColor: look.head }, selected && styles.headSelected]}>
          {done ? (
            <Ionicons name="checkmark" size={13} color={colors.textInverse} />
          ) : (
            <MaterialCommunityIcons name={PIN_ICON[pin.kind]} size={active ? 18 : 14} color={active ? colors.goldHighlight : colors.textInverse} />
          )}
        </View>
        {done ? null : <View style={[styles.tip, { borderTopColor: look.head }]} />}
      </View>
    </Marker>
  );
}, sameMarker);

const styles = StyleSheet.create({
  container: { flex: 1, overflow: "hidden", backgroundColor: colors.surfaceMuted },
  unavailable: { alignItems: "center", justifyContent: "center", gap: spacing.xs, padding: spacing.lg },
  unavailableTitle: { ...typography.heading, color: colors.text, textAlign: "center" },
  unavailableBody: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  controls: { position: "absolute", right: spacing.sm, gap: spacing.xs },
  control: {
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
  pressed: { opacity: 0.85 },
  markerWrap: { alignItems: "center", paddingHorizontal: 2, paddingTop: 2 },
  namePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    maxWidth: 176,
    paddingHorizontal: spacing.xs,
    paddingVertical: 3,
    marginBottom: 3,
    borderRadius: radii.pill,
    borderWidth: 1.5,
  },
  namePillDone: { paddingVertical: 1, borderWidth: 1, maxWidth: 140 },
  nameText: { ...typography.label, flexShrink: 1 },
  nameTextDone: { ...typography.micro },
  tag: { paddingHorizontal: 5, borderRadius: radii.pill },
  tagText: { fontSize: 9, lineHeight: 13, fontWeight: "700", letterSpacing: 0.4, textTransform: "uppercase" },
  head: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: colors.surface },
  headActive: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: colors.surface },
  headDone: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: colors.surface, marginBottom: 2 },
  headSelected: { borderColor: colors.goldHighlight },
  tip: {
    marginTop: -2,
    width: 0,
    height: 0,
    borderLeftWidth: 6,
    borderRightWidth: 6,
    borderTopWidth: 8,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
  },
});
