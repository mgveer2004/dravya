import { useState, type ReactNode } from "react";
import { StyleSheet, View, type LayoutChangeEvent, type StyleProp, type ViewStyle, useWindowDimensions } from "react-native";
import { buildGlowLayers, GLOW_HEIGHT } from "../theme/glow";
import { colors } from "../theme/tokens";

type AmbientGoldCanvasProps = {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Vertical reach of the glow in dp (default 340). */
  glowHeight?: number;
};

/**
 * The crisp off-white canvas (#F8F9FB) with a soft, edge-free champagne-gold glow fading behind the top of the screen.
 * Built from stacked faint ellipses (pure Views, `pointerEvents="none"`), so it needs no gradient library or native code.
 */
export function AmbientGoldCanvas({ children, style, glowHeight = GLOW_HEIGHT }: AmbientGoldCanvasProps) {
  const window = useWindowDimensions();
  const [width, setWidth] = useState(window.width);
  const onLayout = (e: LayoutChangeEvent) => {
    const next = Math.round(e.nativeEvent.layout.width);
    if (next > 0 && next !== width) setWidth(next);
  };
  const layers = buildGlowLayers(width, glowHeight);

  return (
    <View style={[styles.root, style]} onLayout={onLayout}>
      <View pointerEvents="none" style={[styles.glow, { height: glowHeight }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {layers.map((layer, index) => (
          <View
            key={index}
            style={{
              position: "absolute",
              top: layer.top,
              left: layer.left,
              width: layer.width,
              height: layer.height,
              borderRadius: layer.height / 2,
              opacity: layer.opacity,
              backgroundColor: layer.warm ? colors.glowWarm : colors.glowSoft,
            }}
          />
        ))}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  glow: { position: "absolute", top: 0, left: 0, right: 0, overflow: "hidden" },
});
