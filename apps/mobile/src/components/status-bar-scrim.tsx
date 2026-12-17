import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "../theme/tokens";
import { GoldenHeaderBand } from "./golden-header-band";

/**
 * Opaque strip behind the system status bar for edge-to-edge screens whose content scrolls from the very top (MR Home).
 * It paints the same porcelain + champagne glow the screen shows at rest, so it is invisible until content scrolls
 * under it, and then hides that content instead of letting it collide with the clock and battery icons.
 */
export function StatusBarScrim() {
  const { top } = useSafeAreaInsets();
  if (top <= 0) return null;
  return (
    <View pointerEvents="none" style={[styles.scrim, { height: top }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <GoldenHeaderBand />
    </View>
  );
}

const styles = StyleSheet.create({
  scrim: { position: "absolute", top: 0, left: 0, right: 0, overflow: "hidden", backgroundColor: colors.porcelain, zIndex: 1, elevation: 1 },
});
