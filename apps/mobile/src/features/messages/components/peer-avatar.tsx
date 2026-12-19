import { StyleSheet, Text, View } from "react-native";
import { colors, radii } from "../../../theme/tokens";
import { initialsOf } from "../messages-model";

/** Champagne initials circle for a DM peer. */
export function PeerAvatar({ name, size = 44 }: { name: string; size?: number }) {
  return (
    <View style={[styles.circle, { width: size, height: size }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text style={[styles.initials, { fontSize: Math.round(size * 0.36) }]} maxFontSizeMultiplier={1}>
        {initialsOf(name)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  circle: { borderRadius: radii.pill, backgroundColor: colors.goldBadge, borderWidth: 1, borderColor: colors.goldBorder, alignItems: "center", justifyContent: "center" },
  initials: { fontWeight: "700", color: colors.goldText },
});
