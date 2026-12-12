import { useMemo } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { buildAuraRings, buildGlowSlices, getGlowHeight, GLOW_VIEWPORT_FRACTION } from "../theme/header-band";

const SLICES = buildGlowSlices();

/**
 * Seamless luminous champagne-gold glow behind the top of a screen: from the very top edge (status bar included) down
 * `reach` of the viewport (MR Home: ~72%), dissolving into the canvas with no bottom edge. Layer A is a 24-slice vertical
 * dissolve, layer B soft radial auras. Pure Views with `pointerEvents="none"`: no gradient library or native code.
 */
export function GoldenHeaderBand({ reach = GLOW_VIEWPORT_FRACTION }: { reach?: number }) {
  const { width, height } = useWindowDimensions();
  const glowHeight = getGlowHeight(height, reach);
  const rings = useMemo(() => buildAuraRings(width), [width]);

  return (
    <View
      pointerEvents="none"
      style={[styles.root, { height: glowHeight }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={styles.stack}>
        {SLICES.map((color, index) => (
          <View key={index} style={{ flex: 1, backgroundColor: color }} />
        ))}
      </View>
      {rings.map((ring, index) => (
        <View
          key={index}
          style={{
            position: "absolute",
            top: ring.top,
            left: ring.left,
            width: ring.size,
            height: ring.size,
            borderRadius: 9999,
            backgroundColor: ring.backgroundColor,
          }}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { position: "absolute", top: 0, left: 0, right: 0, overflow: "hidden" },
  stack: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, flexDirection: "column" },
});
