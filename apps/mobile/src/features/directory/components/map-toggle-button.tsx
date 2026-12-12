import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, View } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { colors, radii } from "../../../theme/tokens";

export const MAP_TOGGLE_SIZE = 46;

type Props = { view: "list" | "map"; onToggle: () => void };

/**
 * List <-> Map toggle beside the search bar. In List view: a layered map tile with a solid ink location pin on top, on
 * white. In Map view: a clean list glyph in burnished gold on warm champagne.
 */
export function MapToggleButton({ view, onToggle }: Props) {
  const inMap = view === "map";
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={inMap ? "Show directory list" : "Show territory map"}
      onPress={onToggle}
      style={[styles.button, inMap && styles.buttonActive]}
    >
      {inMap ? (
        <Ionicons name="list" size={24} color={colors.goldText} />
      ) : (
        <View style={styles.glyph} accessible={false} importantForAccessibility="no-hide-descendants">
          <Ionicons name="map" size={26} color={colors.borderInput} />
          <View style={styles.pin}>
            <Ionicons name="location" size={19} color={colors.text} />
          </View>
        </View>
      )}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  button: {
    width: MAP_TOGGLE_SIZE,
    height: MAP_TOGGLE_SIZE,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  buttonActive: { backgroundColor: colors.tabActivePill, borderColor: colors.goldBorder },
  glyph: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },
  pin: { position: "absolute", top: -1, alignItems: "center" },
});
