import Ionicons from "@expo/vector-icons/Ionicons";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { colors, radii, shadows, spacing, typography } from "../../../theme/tokens";

type EodStateCardProps =
  | { kind: "loading" }
  | { kind: "error"; message: string; onRetry: () => void }
  | { kind: "empty"; message: string };

/** Centered loading, error-with-Retry, or friendly empty-day card for the selected date. */
export function EodStateCard(props: EodStateCardProps) {
  if (props.kind === "loading") {
    return (
      <View style={styles.card} accessibilityLabel="Loading EOD report">
        <ActivityIndicator color={colors.goldText} />
        <Text style={styles.muted}>Loading this day&apos;s report…</Text>
      </View>
    );
  }
  const error = props.kind === "error";
  return (
    <View style={styles.card}>
      <View style={[styles.icon, error ? styles.iconError : styles.iconEmpty]}>
        <Ionicons
          name={error ? "cloud-offline-outline" : "calendar-clear-outline"}
          size={24}
          color={error ? colors.status.error.fg : colors.goldText}
        />
      </View>
      <Text style={styles.message} accessibilityRole={error ? "alert" : undefined}>
        {props.message}
      </Text>
      {props.kind === "error" ? (
        <Button label="Retry" leadingIcon="refresh-outline" onPress={props.onRetry} containerStyle={styles.retry} />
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
    ...shadows.card,
  },
  icon: { width: 48, height: 48, borderRadius: 24, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  iconError: { backgroundColor: colors.status.error.bg, borderColor: colors.status.error.border },
  iconEmpty: { backgroundColor: colors.goldBadge, borderColor: colors.goldBorder },
  message: { ...typography.body, color: colors.text, textAlign: "center" },
  muted: { ...typography.body, color: colors.textMuted, textAlign: "center" },
  retry: { alignSelf: "stretch" },
});
