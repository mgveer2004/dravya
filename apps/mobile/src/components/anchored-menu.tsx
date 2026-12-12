import { useCallback, useState, type ReactNode, type RefObject } from "react";
import { Modal, Pressable, StyleSheet, View, useWindowDimensions, type HostInstance } from "react-native";
import { colors, radii, shadows } from "../theme/tokens";
import { computeMenuPosition, type AnchorRect } from "./anchored-menu-position";

type AnchoredMenuProps = {
  visible: boolean;
  anchor: AnchorRect | null;
  onClose: () => void;
  /** Menu width in dp (clamped to the screen). */
  width: number;
  /** Which edge of the anchor the menu lines up with. */
  align?: "left" | "right";
  accessibilityLabel: string;
  children: ReactNode;
};

/**
 * Compact popover anchored directly under a button (NOT a bottom sheet): a transparent full-screen catcher closes it on any
 * outside tap, and the card is placed from the anchor's window rectangle so it never leaves the screen.
 */
export function AnchoredMenu({ visible, anchor, onClose, width, align = "left", accessibilityLabel, children }: AnchoredMenuProps) {
  const { width: screenWidth } = useWindowDimensions();
  const position = anchor ? computeMenuPosition(anchor, width, screenWidth, align) : null;

  return (
    <Modal visible={visible && position !== null} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel={`Close ${accessibilityLabel}`} />
      {position ? (
        <View style={[styles.menu, { top: position.top, left: position.left, width: position.width }]} accessibilityViewIsModal accessibilityLabel={accessibilityLabel}>
          {children}
        </View>
      ) : null}
    </Modal>
  );
}

/**
 * Anchoring state for a menu. The caller owns the trigger ref (`const triggerRef = useRef<HostInstance | null>(null)` on a
 * `<View ref={triggerRef} collapsable={false}>`); `open` measures it in window coordinates first, then shows the menu.
 */
export function useMenuAnchor(triggerRef: RefObject<HostInstance | null>): {
  anchor: AnchorRect | null;
  visible: boolean;
  open: () => void;
  close: () => void;
} {
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const [visible, setVisible] = useState(false);

  const open = useCallback(() => {
    const node = triggerRef.current;
    if (!node) return;
    node.measureInWindow((x, y, width, height) => {
      setAnchor({ x, y, width, height });
      setVisible(true);
    });
  }, [triggerRef]);
  const close = useCallback(() => setVisible(false), []);

  return { anchor, visible, open, close };
}

const styles = StyleSheet.create({
  menu: {
    position: "absolute",
    overflow: "hidden",
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderModal,
    backgroundColor: colors.surface,
    ...shadows.modal,
  },
});
