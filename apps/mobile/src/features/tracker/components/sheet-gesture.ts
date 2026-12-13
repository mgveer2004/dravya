import { Animated, Easing, PanResponder } from "react-native";
import { motion } from "../../../theme/tokens";

const DRAG_SLOP = 6;
const FLING_VELOCITY = 0.5;

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

export type SheetGesture = ReturnType<typeof createSheetGesture>;

/**
 * Drag + fling between the two snap points of DraggableSheet. `translateY` is 0 when open and `hiddenOffset` when
 * collapsed. Created once per sheet; `sync` hands it the latest layout and callback after each render.
 */
export function createSheetGesture(translateY: Animated.Value, initialPosition: number) {
  let hiddenOffset = 0;
  let position = initialPosition;
  let start = 0;
  let placed = false;
  let onSettle: (open: boolean) => void = () => undefined;

  const animateTo = (open: boolean) => {
    position = open ? 0 : hiddenOffset;
    Animated.timing(translateY, { toValue: position, duration: motion.modal, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  };

  const settle = (open: boolean) => {
    animateTo(open);
    onSettle(open);
  };

  const responder = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => hiddenOffset > 0 && Math.abs(g.dy) > DRAG_SLOP && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderGrant: () => {
      translateY.stopAnimation();
      start = position;
    },
    onPanResponderMove: (_, g) => {
      position = clamp(start + g.dy, hiddenOffset);
      translateY.setValue(position);
    },
    onPanResponderRelease: (_, g) => settle(g.vy < -FLING_VELOCITY ? true : g.vy > FLING_VELOCITY ? false : position < hiddenOffset / 2),
    onPanResponderTerminate: () => settle(position < hiddenOffset / 2),
  });

  return {
    panHandlers: responder.panHandlers,
    sync(next: { hiddenOffset: number; onSettle: (open: boolean) => void }) {
      hiddenOffset = next.hiddenOffset;
      onSettle = next.onSettle;
    },
    /** Moves to a snap point: a jump for the first measured layout, a glide after that. */
    snap(open: boolean) {
      if (placed) return animateTo(open);
      placed = true;
      position = open ? 0 : hiddenOffset;
      translateY.setValue(position);
    },
  };
}
