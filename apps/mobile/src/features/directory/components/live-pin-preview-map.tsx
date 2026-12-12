import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import MapView, { Marker } from "react-native-maps";
import { colors, fontScale, radii, shadows, spacing, typography } from "../../../theme/tokens";
import type { VerifiedPin } from "../gps-pin";
import { DEFAULT_PREVIEW_MAP_TYPE, PREVIEW_MAP_TYPE_OPTIONS, previewRegion, type PreviewMapType } from "../live-pin";
import { MAP_CHOICE } from "./map-choice";

type Props = { pin: VerifiedPin };

/**
 * Read-only, building-level preview of the locked live pin: satellite imagery with street and building labels by
 * default (`Satellite | Map` switches to full road tiles; no clean style here, unlike the Territory Map). The map cannot
 * be panned, zoomed, rotated or tapped, and the marker cannot be dragged: the only way to move the pin is a fresh
 * <= 20 m fix via Re-lock Live GPS.
 */
export function LivePinPreviewMap({ pin }: Props) {
  const region = useMemo(() => previewRegion(pin), [pin]);
  const [mapType, setMapType] = useState<PreviewMapType>(DEFAULT_PREVIEW_MAP_TYPE);
  const pinKey = `${pin.latitude},${pin.longitude}`;

  if (!MAP_CHOICE.available) {
    return (
      <View style={[styles.mapBox, styles.unavailable]}>
        <Ionicons name="map-outline" size={24} color={colors.textMuted} />
        <Text style={styles.unavailableText}>The map is not set up in this build. Your pin is saved exactly at your live GPS fix.</Text>
      </View>
    );
  }

  return (
    <View style={styles.mapBox}>
      <View style={StyleSheet.absoluteFill} pointerEvents="none" accessible accessibilityLabel="Map preview of your live GPS pin">
        <MapView
          key={pinKey}
          style={StyleSheet.absoluteFill}
          provider={MAP_CHOICE.provider}
          mapType={mapType}
          initialRegion={region}
          scrollEnabled={false}
          zoomEnabled={false}
          rotateEnabled={false}
          pitchEnabled={false}
          showsPointsOfInterests
          showsBuildings
          showsTraffic={false}
          showsIndoors={false}
          toolbarEnabled={false}
          showsMyLocationButton={false}
        >
          <Marker coordinate={{ latitude: pin.latitude, longitude: pin.longitude }} pinColor={colors.gold} draggable={false} tracksViewChanges={false} />
        </MapView>
      </View>
      <View style={styles.toggle} accessibilityRole="radiogroup" accessibilityLabel="Map view">
        {PREVIEW_MAP_TYPE_OPTIONS.map((option) => {
          const active = option.value === mapType;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${option.label} view`}
              hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
              onPress={() => setMapType(option.value)}
              style={[styles.segment, active && styles.segmentActive]}
            >
              <Text style={[styles.segmentText, active && styles.segmentTextActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  mapBox: { height: 184, borderRadius: radii.md, overflow: "hidden", borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceMuted },
  unavailable: { alignItems: "center", justifyContent: "center", gap: spacing.xs, padding: spacing.md },
  unavailableText: { ...typography.caption, color: colors.textSecondary, textAlign: "center" },
  toggle: {
    position: "absolute",
    top: spacing.xs,
    right: spacing.xs,
    flexDirection: "row",
    padding: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    ...shadows.card,
  },
  segment: { height: 32, justifyContent: "center", paddingHorizontal: spacing.sm, borderRadius: radii.pill },
  segmentActive: { backgroundColor: colors.tabActivePill },
  segmentText: { ...typography.label, color: colors.textSecondary },
  segmentTextActive: { color: colors.goldText },
});
