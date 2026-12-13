import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { colors, radii, shadows, touchTarget } from "../../../theme/tokens";
import { MAP_LAYER_LABEL, nextMapLayer, type MapLayer } from "../map-layer";

type Props = { layer: MapLayer; onChange: (layer: MapLayer) => void };

/** Floating Satellite <-> Standard switch. The glyph previews the layer the tap switches to. */
export function MapLayerToggle({ layer, onChange }: Props) {
  const next = nextMapLayer(layer);
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={`Switch to ${MAP_LAYER_LABEL[next]} map`}
      accessibilityHint={`Showing the ${MAP_LAYER_LABEL[layer]} map`}
      onPress={() => onChange(next)}
      style={styles.control}
    >
      <Ionicons name={next === "standard" ? "map-outline" : "earth-outline"} size={22} color={colors.field.primary} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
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
});
