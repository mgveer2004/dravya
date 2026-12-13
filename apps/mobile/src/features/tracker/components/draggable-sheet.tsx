import { useEffect, useState, type ReactNode } from "react";
import { Animated, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, radii, shadows, spacing } from "../../../theme/tokens";
import { createSheetGesture } from "./sheet-gesture";

type Props = {
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  /** Always visible (the collapsed state): title row and the primary actions. */
  header: ReactNode;
  /** Revealed by dragging up; null makes the sheet a fixed card. */
  body: ReactNode | null;
  /** Height of the visible collapsed sheet, so the map keeps its pins, controls and preview card clear of it. */
  onCollapsedHeightChange: (height: number) => void;
};

const MAX_BODY_SHARE = 0.5;
const UNMEASURED_OFFSET = 2000;

/**
 * Two-snap bottom sheet pinned over the map (Google Maps style) on plain Animated + PanResponder: collapsed shows only
 * the header, dragging (or tapping the handle) slides the body up. Translation runs on the native driver.
 */
export function DraggableSheet({ expanded, onExpandedChange, header, body, onCollapsedHeightChange }: Props) {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [sheetHeight, setSheetHeight] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [translateY] = useState(() => new Animated.Value(UNMEASURED_OFFSET));
  const [gesture] = useState(() => createSheetGesture(translateY, UNMEASURED_OFFSET));
  const bottomPad = Math.max(insets.bottom, spacing.sm) + spacing.xs;
  const measured = sheetHeight > 0 && headerHeight > 0;
  const collapsedHeight = headerHeight + bottomPad;
  const hiddenOffset = body && measured ? Math.max(0, sheetHeight - collapsedHeight) : 0;
  const isOpen = expanded && hiddenOffset > 0;

  useEffect(() => {
    gesture.sync({ hiddenOffset, onSettle: onExpandedChange });
  });

  // Runs after the sync above, so the snap uses this render's layout.
  useEffect(() => {
    if (measured) gesture.snap(isOpen);
  }, [measured, isOpen, hiddenOffset, gesture]);

  useEffect(() => {
    if (headerHeight > 0) onCollapsedHeightChange(collapsedHeight);
  }, [collapsedHeight, headerHeight, onCollapsedHeightChange]);

  const bodyOpacity = hiddenOffset > 0 ? translateY.interpolate({ inputRange: [0, hiddenOffset], outputRange: [1, 0], extrapolate: "clamp" }) : 1;

  return (
    <Animated.View
      style={[styles.sheet, { opacity: measured ? 1 : 0, transform: [{ translateY }] }]}
      onLayout={(event) => setSheetHeight(Math.round(event.nativeEvent.layout.height))}
    >
      <View {...gesture.panHandlers} onLayout={(event) => setHeaderHeight(Math.round(event.nativeEvent.layout.height))}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={body ? (isOpen ? "Collapse stop details" : "Expand stop details") : "Sheet handle"}
          disabled={!body}
          onPress={() => onExpandedChange(!isOpen)}
          hitSlop={{ top: 8, bottom: 4, left: 48, right: 48 }}
          style={styles.handleArea}
        >
          <View style={styles.grabber} />
        </Pressable>
        <View style={styles.header}>{header}</View>
      </View>
      {body ? (
        <Animated.View style={{ opacity: bodyOpacity }} pointerEvents={isOpen ? "auto" : "none"}>
          <ScrollView
            style={{ maxHeight: windowHeight * MAX_BODY_SHARE }}
            contentContainerStyle={[styles.body, { paddingBottom: bottomPad + spacing.xs }]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {body}
          </ScrollView>
        </Animated.View>
      ) : (
        <View style={{ height: bottomPad }} />
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: colors.borderModal,
    ...shadows.modal,
  },
  handleArea: { alignItems: "center", justifyContent: "center", height: spacing.lg },
  grabber: { width: 40, height: 5, borderRadius: radii.pill, backgroundColor: colors.borderInput },
  header: { paddingHorizontal: spacing.md, paddingBottom: spacing.xs },
  body: { paddingHorizontal: spacing.md, paddingTop: spacing.xs, gap: spacing.sm },
});
