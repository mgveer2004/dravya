import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, sizes, typography, type StatusTone } from "../../../theme/tokens";
import type { PillTone } from "../view-models";

export const TONE_COLORS: Readonly<Record<PillTone, StatusTone>> = {
  neutral: { fg: colors.textSecondary, bg: colors.surfaceMuted, border: colors.border },
  brand: { fg: colors.goldText, bg: colors.surfaceTint, border: colors.goldBorder },
  success: colors.status.success,
  warning: colors.status.warning,
  danger: colors.status.error,
  info: colors.status.info,
};

type Props = { label: string; tone: PillTone; icon?: keyof typeof Ionicons.glyphMap; dot?: boolean };

/** 28px soft tinted status pill (text + colour, never colour alone); single line so it never breaks mid-word. */
export function TrackerPill({ label, tone, icon, dot = false }: Props) {
  const t = TONE_COLORS[tone];
  return (
    <View style={[styles.pill, { backgroundColor: t.bg, borderColor: t.border }]} accessible accessibilityLabel={label}>
      {dot ? <View style={[styles.dot, { backgroundColor: t.fg }]} /> : null}
      {icon ? <Ionicons name={icon} size={14} color={t.fg} /> : null}
      <Text style={[styles.label, { color: t.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: sizes.pill,
    paddingHorizontal: 10,
    borderRadius: radii.pill,
    borderWidth: 1,
    flexShrink: 1,
    maxWidth: "100%",
  },
  dot: { width: 6, height: 6, borderRadius: radii.pill },
  label: { ...typography.label, flexShrink: 1 },
});
