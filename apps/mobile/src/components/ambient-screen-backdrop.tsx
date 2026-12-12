import type { ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { SCREEN_GLOW_VIEWPORT_FRACTION } from "../theme/header-band";
import { colors } from "../theme/tokens";
import { GoldenHeaderBand } from "./golden-header-band";

type Props = { children?: ReactNode; style?: StyleProp<ViewStyle>; reach?: number };

/**
 * The MR Home champagne-gold top glow on the crisp #F8F9FB canvas, for every full-page screen (Directory, profiles,
 * Add Doctor / Add Chemist). The glow is fixed behind the status bar and header and dissolves with no seam.
 */
export function AmbientScreenBackdrop({ children, style, reach = SCREEN_GLOW_VIEWPORT_FRACTION }: Props) {
  return (
    <View style={[styles.root, style]}>
      <GoldenHeaderBand reach={reach} />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
});
