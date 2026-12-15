import Ionicons from "@expo/vector-icons/Ionicons";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, sizes, spacing, typography } from "../theme/tokens";

type ConfirmModalProps = {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Destructive actions (Delete, Sign Out) use the medallion crimson. */
  tone?: "destructive" | "default";
  icon?: keyof typeof Ionicons.glyphMap;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

/** Centered Dravya confirmation: cream card, charcoal type, and a crimson action for destructive choices. */
export function ConfirmModal({
  visible,
  title,
  message,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "destructive",
  icon = "alert-circle-outline",
  busy = false,
  onCancel,
  onConfirm,
}: ConfirmModalProps) {
  const dismiss = () => {
    if (!busy) onCancel();
  };
  const iconColor = tone === "destructive" ? colors.medallionCrimson : colors.goldText;
  const confirmStyle = tone === "destructive" ? styles.confirmDanger : styles.confirmDefault;

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={dismiss}>
      <View style={styles.scrim}>
        <Pressable style={styles.backdrop} onPress={dismiss} accessibilityRole="button" accessibilityLabel="Dismiss" />
        <View style={styles.card} accessibilityViewIsModal>
          <View style={styles.badge}>
            <Ionicons name={icon} size={22} color={iconColor} />
          </View>
          <Text style={styles.title} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
            {title}
          </Text>
          <Text style={styles.message} maxFontSizeMultiplier={fontScale.header}>
            {message}
          </Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={cancelLabel}
              disabled={busy}
              onPress={dismiss}
              style={({ pressed }) => [styles.button, styles.cancel, pressed && !busy && styles.pressed]}
            >
              <Text style={styles.cancelText} maxFontSizeMultiplier={fontScale.header}>
                {cancelLabel}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={confirmLabel}
              disabled={busy}
              onPress={onConfirm}
              style={({ pressed }) => [styles.button, confirmStyle, pressed && !busy && styles.pressed, busy && styles.busy]}
            >
              {busy ? (
                <ActivityIndicator color={colors.textInverse} />
              ) : (
                <Text style={styles.confirmText} maxFontSizeMultiplier={fontScale.header}>
                  {confirmLabel}
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: colors.scrim, alignItems: "center", justifyContent: "center", padding: spacing.lg },
  backdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  card: {
    width: "100%",
    maxWidth: 400,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.sm,
    ...shadows.modal,
  },
  badge: {
    alignSelf: "center",
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceTint,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  title: { ...typography.title, color: colors.text, textAlign: "center" },
  message: { ...typography.body, color: colors.text, textAlign: "center" },
  actions: { flexDirection: "row", gap: spacing.xs, marginTop: spacing.xs },
  button: {
    flex: 1,
    minHeight: sizes.button,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
  },
  cancel: { backgroundColor: colors.surfaceMuted, borderWidth: 1, borderColor: colors.border },
  cancelText: { ...typography.button, color: colors.text },
  confirmDanger: { backgroundColor: colors.medallionCrimson },
  confirmDefault: { backgroundColor: colors.gold },
  confirmText: { ...typography.button, color: colors.textInverse },
  pressed: { opacity: 0.88 },
  busy: { opacity: 0.7 },
});
