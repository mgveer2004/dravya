import { Image, StyleSheet, View } from "react-native";
import { colors, shadows } from "../theme/tokens";
import { getLogoImageLayout, getLogoRingWidth } from "../theme/logo-geometry";

const LOGO_SOURCE = require("../../assets/images/logo.png") as number;

type DravyaLogoProps = {
  /** Outer diameter in dp, ring included. */
  size?: number;
  /** Login-style 1.5px gold halo ring (#E8C868) with a faint warm glow; otherwise a crisp 1px ring. */
  halo?: boolean;
};

/** The Dravya medallion, clipped to a perfect circle (no square corners ever) and framed by a metallic gold ring. */
export function DravyaLogo({ size = 40, halo = false }: DravyaLogoProps) {
  const ringWidth = getLogoRingWidth(halo);
  const inner = Math.max(0, size - ringWidth * 2);
  const layout = getLogoImageLayout(inner);

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel="Dravya Health logo"
      style={[
        styles.ring,
        halo ? shadows.halo : null,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: ringWidth,
          borderColor: halo ? colors.goldRing : colors.goldRingSoft,
        },
      ]}
    >
      <View style={[styles.clip, { width: inner, height: inner, borderRadius: inner / 2 }]}>
        <Image
          source={LOGO_SOURCE}
          resizeMode="stretch"
          style={{ position: "absolute", width: layout.width, height: layout.height, left: layout.left, top: layout.top }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  ring: { backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  clip: { overflow: "hidden", backgroundColor: colors.surface },
});
