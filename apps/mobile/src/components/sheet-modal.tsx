import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, radii, shadows, spacing, typography } from "../theme/tokens";

type SheetModalProps = {
  visible: boolean;
  title: string;
  onClose: () => void;
  /** Compact action beside the title (e.g. `+ Add Stop`). */
  headerRight?: ReactNode;
  children: ReactNode;
};

/** Small clean bottom sheet over the design-system scrim: grabber, title, content. Tapping the scrim closes it. */
export function SheetModal({ visible, title, onClose, headerRight, children }: SheetModalProps) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.scrim} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <Pressable style={styles.fill} onPress={onClose} accessibilityRole="button" accessibilityLabel={`Close ${title}`} />
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.xs }]}>
          <View style={styles.grabber} />
          <View style={styles.titleRow}>
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
            {headerRight}
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: colors.scrim, justifyContent: "flex-end" },
  fill: { flex: 1 },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: colors.borderModal,
    paddingHorizontal: spacing.screen,
    paddingTop: spacing.xs,
    gap: spacing.sm,
    maxHeight: "80%",
    ...shadows.modal,
  },
  grabber: { alignSelf: "center", width: 40, height: 4, borderRadius: radii.pill, backgroundColor: colors.borderInput },
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.xxs },
  title: { ...typography.title, color: colors.text, flex: 1, minWidth: 0 },
});
