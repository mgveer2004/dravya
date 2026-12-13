import type { ReactNode } from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import { colors, radii, shadows, spacing, typography } from "../../../theme/tokens";

type Props = {
  visible: boolean;
  title: string;
  /** Android back. Omit for a modal that must be answered with one of its buttons. */
  onRequestClose?: () => void;
  children: ReactNode;
};

/** Centered design-system popup (22px card over the scrim). The scrim never dismisses it: every exit is a button. */
export function PopupModal({ visible, title, onRequestClose, children }: Props) {
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onRequestClose ?? (() => undefined)}>
      <View style={styles.scrim}>
        <View style={styles.card} accessibilityViewIsModal>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
          {children}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: colors.scrim, alignItems: "center", justifyContent: "center", padding: spacing.md },
  card: {
    width: "100%",
    maxWidth: 420,
    gap: spacing.md,
    padding: spacing.screen,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderModal,
    ...shadows.modal,
  },
  title: { ...typography.title, color: colors.text },
});
