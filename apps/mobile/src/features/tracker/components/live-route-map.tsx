import Ionicons from "@expo/vector-icons/Ionicons";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import MapView, { Circle, Marker } from "react-native-maps";
import { colors, radii, shadows, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import { MAP_CHOICE, MAP_STYLE } from "../../directory/components/map-choice";
import { computeMapRegion } from "../../directory/map-pins";
import type { LatLng, PinKind } from "../types";
import type { MapPinDescriptor } from "../view-models";
import { TONE_COLORS } from "./tracker-pill";

type Props = {
  pins: readonly MapPinDescriptor[];
  focus: readonly LatLng[];
  userFix: LatLng | null;
  /** The camera re-fits whenever the active stop changes. */
  activeStopId: string | null;
  onOpenStops: () => void;
};

const FIT_PADDING = { top: 72, right: 72, bottom: 56, left: 56 };
const RECENTER_DELTA = 0.008;

const PIN_ICON: Record<PinKind, keyof typeof MaterialCommunityIcons.glyphMap> = {
  FRONT_DOOR: "stethoscope",
  MAIN_GATE: "hospital-building",
  CHEMIST: "storefront",
};

const toCoordinate = (point: LatLng) => ({ latitude: point.lat, longitude: point.lng });

/**
 * Live route map on the same tiles and clean style as the Territory Map. Only the active stop's pins are drawn armed
 * (gold, with the arrival circle); upcoming stops are muted gray and finished stops carry a check. Drawing only: the
 * arrival, doorstep and leave checks all run in the tracker engine from raw GPS fixes.
 */
export function LiveRouteMap(props: Props) {
  if (!MAP_CHOICE.available) return <MapUnavailable onOpenStops={props.onOpenStops} />;
  return <ConfiguredMap {...props} provider={MAP_CHOICE.provider} />;
}

function MapUnavailable({ onOpenStops }: { onOpenStops: () => void }) {
  return (
    <View style={[styles.container, styles.unavailable]}>
      <Ionicons name="map-outline" size={28} color={colors.textMuted} />
      <Text style={styles.unavailableTitle}>Map is not set up in this build</Text>
      <Text style={styles.unavailableBody}>Arrival detection and visit checks keep working without it.</Text>
      <MapControl icon="list-outline" label="Today's Stops" onPress={onOpenStops} />
    </View>
  );
}

function ConfiguredMap({ pins, focus, userFix, activeStopId, onOpenStops, provider }: Props & { provider: "google" | undefined }) {
  const mapRef = useRef<MapView>(null);
  const cameraPoints = useMemo(() => [...focus, ...(userFix ? [userFix] : [])].map(toCoordinate), [focus, userFix]);
  const [initialRegion] = useState(() => computeMapRegion(cameraPoints));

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

  return (
    <View style={styles.container}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        provider={provider}
        customMapStyle={MAP_STYLE}
        initialRegion={initialRegion}
        showsUserLocation
        showsMyLocationButton={false}
        showsPointsOfInterests={false}
        showsBuildings={false}
        showsTraffic={false}
        showsIndoors={false}
        toolbarEnabled={false}
        rotateEnabled={false}
        pitchEnabled={false}
        accessibilityLabel="Live route map"
      >
        {pins.map((pin) =>
          pin.radiusM === null ? null : (
            <Circle
              key={`circle:${pin.key}`}
              center={{ latitude: pin.latitude, longitude: pin.longitude }}
              radius={pin.radiusM}
              strokeColor={colors.geofenceStroke}
              strokeWidth={1.5}
              fillColor={colors.geofenceFill}
            />
          ),
        )}
        {pins.map((pin) => (
          <StopPinMarker key={pin.key} pin={pin} />
        ))}
      </MapView>

      <View style={styles.controls} pointerEvents="box-none">
        <MapControl icon="locate-outline" label="Recenter on Me" onPress={recenter} />
        <MapControl icon="list-outline" label="Today's Stops" onPress={onOpenStops} />
      </View>
    </View>
  );
}

function MapControl({ icon, label, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.control, pressed && styles.pressed]}>
      <Ionicons name={icon} size={22} color={colors.text} />
    </Pressable>
  );
}

/** Custom marker; its bitmap only re-renders briefly after mount or a category change. */
function StopPinMarker({ pin }: { pin: MapPinDescriptor }) {
  const renderKey = `${pin.category}|${pin.tone}`;
  const [settledKey, setSettledKey] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(renderKey), 400);
    return () => clearTimeout(timer);
  }, [renderKey]);

  const active = pin.category === "ACTIVE_ARMED";
  const tone = TONE_COLORS[pin.tone];
  return (
    <Marker
      coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
      tracksViewChanges={settledKey !== renderKey}
      anchor={{ x: 0.5, y: active ? 1 : 0.5 }}
      zIndex={active ? 10 : pin.category === "COMPLETED" ? 2 : 1}
      accessibilityLabel={`${pin.title}, ${active ? "active" : pin.category === "COMPLETED" ? "finished" : "upcoming"}`}
    >
      {active ? (
        <View style={styles.activeWrap}>
          <View style={styles.activeHead}>
            <MaterialCommunityIcons name={PIN_ICON[pin.kind]} size={18} color={colors.goldInk} />
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{pin.stopNumber}</Text>
            </View>
          </View>
          <View style={styles.activeTip} />
        </View>
      ) : pin.category === "COMPLETED" ? (
        <View style={[styles.smallPin, { backgroundColor: tone.bg, borderColor: tone.fg }]}>
          <Ionicons name="checkmark" size={14} color={tone.fg} />
        </View>
      ) : (
        <View style={[styles.smallPin, styles.upcomingPin]}>
          <Text style={styles.upcomingText}>{pin.stopNumber}</Text>
        </View>
      )}
    </Marker>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, overflow: "hidden", backgroundColor: colors.surfaceMuted },
  unavailable: { alignItems: "center", justifyContent: "center", gap: spacing.xs, padding: spacing.lg },
  unavailableTitle: { ...typography.heading, color: colors.text, textAlign: "center" },
  unavailableBody: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  controls: { position: "absolute", top: spacing.sm, right: spacing.sm, gap: spacing.xs },
  control: {
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderInput,
    ...shadows.card,
  },
  pressed: { opacity: 0.85 },
  activeWrap: { alignItems: "center", padding: 4 },
  activeHead: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldHero,
    borderWidth: 3,
    borderColor: colors.surface,
  },
  activeTip: {
    marginTop: -2,
    width: 0,
    height: 0,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderTopWidth: 9,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    borderTopColor: colors.goldHero,
  },
  badge: {
    position: "absolute",
    top: -8,
    right: -10,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.action,
  },
  badgeText: { fontSize: 11, lineHeight: 13, fontWeight: "700", color: colors.onAction, ...tabularNums },
  smallPin: { width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center", borderWidth: 2 },
  upcomingPin: { backgroundColor: colors.surfaceMuted, borderColor: colors.textMuted },
  upcomingText: { fontSize: 11, lineHeight: 13, fontWeight: "700", color: colors.textSecondary, ...tabularNums },
});
