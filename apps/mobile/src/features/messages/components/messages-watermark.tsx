import { Image, StyleSheet, Text, View } from "react-native";
import { colors, spacing, typography } from "../../../theme/tokens";

const WATERMARK_SOURCE = require("../../../../assets/logo.webp") as number;
const WATERMARK_SIZE = 160;

/** Decorative faded Dravya logo filling the empty space below a short thread list. Hidden from touch and screen readers. */
export function MessagesWatermark() {
  return (
    <View pointerEvents="none" style={styles.root} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Image source={WATERMARK_SOURCE} resizeMode="contain" style={styles.logo} />
      <Text style={styles.caption}>Direct channel · Dravya Healthcare</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.xs, paddingVertical: spacing.lg },
  logo: { width: WATERMARK_SIZE, height: WATERMARK_SIZE, opacity: 0.08 },
  caption: { ...typography.micro, fontWeight: "500", color: colors.textMuted, opacity: 0.6 },
});
