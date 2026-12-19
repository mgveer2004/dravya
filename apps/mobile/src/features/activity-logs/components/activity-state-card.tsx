import Ionicons from "@expo/vector-icons/Ionicons";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { colors, radii, spacing, typography } from "../../../theme/tokens";

type ActivityStateCardProps =
  | { kind: "loading"; message: string }
  | { kind: "error"; message: string; onRetry: () => void }
  | { kind: "empty"; title: string; message: string; actionLabel?: string; onAction?: () => void };

/** Centered loading, error-with-Retry, or empty card (the list and the detail page share it). */
export function ActivityStateCard(props: ActivityStateCardProps) {
  if (props.kind === "loading") {
    return (
      <View style={styles.card} accessibilityLabel={props.message}>
        <ActivityIndicator color={colors.goldText} />
        <Text style={styles.muted}>{props.message}</Text>
      </View>
    );
  }
  const error = props.kind === "error";
  return (
    <View style={styles.card}>
      <View style={[styles.icon, error ? styles.iconError : styles.iconEmpty]}>
        <Ionicons name={error ? "cloud-offline-outline" : "file-tray-outline"} size={24} color={error ? colors.status.error.fg : colors.goldText} />
      </View>
      {props.kind === "empty" ? (
        <Text style={styles.title} accessibilityRole="header">
          {props.title}
        </Text>
      ) : null}
      <Text style={styles.message} accessibilityRole={error ? "alert" : undefined}>
        {props.message}
      </Text>
      {props.kind === "error" ? <Button label="Retry" leadingIcon="refresh-outline" onPress={props.onRetry} containerStyle={styles.action} /> : null}
      {props.kind === "empty" && props.actionLabel && props.onAction ? (
        <Button label={props.actionLabel} variant="secondary" leadingIcon="funnel-outline" onPress={props.onAction} containerStyle={styles.action} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
    gap: spacing.sm,
  },
  icon: { width: 48, height: 48, borderRadius: 24, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  iconError: { backgroundColor: colors.status.error.bg, borderColor: colors.status.error.border },
  iconEmpty: { backgroundColor: colors.goldBadge, borderColor: colors.goldBorder },
  title: { ...typography.heading, color: colors.text, textAlign: "center" },
  message: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  muted: { ...typography.body, color: colors.textMuted, textAlign: "center" },
  action: { alignSelf: "stretch" },
});
