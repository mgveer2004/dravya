import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, radii, spacing, typography } from "../theme/tokens";

type Tone = "danger" | "warning" | "info" | "success";

const TONES: Record<Tone, { bg: string; fg: string; icon: keyof typeof Ionicons.glyphMap }> = {
  danger: { bg: colors.dangerTint, fg: colors.danger, icon: "alert-circle" },
  warning: { bg: colors.warningTint, fg: colors.warning, icon: "warning" },
  info: { bg: colors.infoTint, fg: colors.info, icon: "information-circle" },
  success: { bg: colors.successTint, fg: colors.success, icon: "checkmark-circle" },
};

export function Banner({ tone, title, message }: { tone: Tone; title?: string; message: string }) {
  const t = TONES[tone];
  return (
    <View
      style={[styles.box, { backgroundColor: t.bg, borderColor: t.fg }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <Ionicons name={t.icon} size={22} color={t.fg} style={styles.icon} />
      <View style={styles.texts}>
        {title ? <Text style={[styles.title, { color: t.fg }]}>{title}</Text> : null}
        <Text style={[styles.message, { color: colors.text }]}>{message}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row",
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.md,
    borderLeftWidth: 5,
  },
  icon: { marginTop: 1 },
  texts: { flex: 1, gap: spacing.xxs },
  title: { ...typography.bodyStrong },
  message: { ...typography.body },
});
