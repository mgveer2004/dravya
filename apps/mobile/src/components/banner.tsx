import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, radii, spacing, typography, type StatusTone } from "../theme/tokens";

type Tone = "danger" | "warning" | "info" | "success";

const TONES: Record<Tone, { tone: StatusTone; icon: keyof typeof Ionicons.glyphMap }> = {
  danger: { tone: colors.status.error, icon: "alert-circle-outline" },
  warning: { tone: colors.status.warning, icon: "warning-outline" },
  info: { tone: colors.status.info, icon: "information-circle-outline" },
  success: { tone: colors.status.success, icon: "checkmark-circle-outline" },
};

/** Soft tinted semantic banner: tinted fill + 1px tinted border + semantic icon (never a loud solid block). */
export function Banner({ tone, title, message }: { tone: Tone; title?: string; message: string }) {
  const { tone: t, icon } = TONES[tone];
  return (
    <View
      style={[styles.box, { backgroundColor: t.bg, borderColor: t.border }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <Ionicons name={icon} size={20} color={t.fg} style={styles.icon} />
      <View style={styles.texts}>
        {title ? <Text style={[styles.title, { color: t.fg }]}>{title}</Text> : null}
        <Text style={[styles.message, { color: tone === "danger" ? t.fg : colors.text }]}>{message}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row",
    gap: spacing.sm,
    padding: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  icon: { marginTop: 1 },
  texts: { flex: 1, gap: spacing.xxs },
  title: { ...typography.bodyStrong },
  message: { ...typography.body },
});
