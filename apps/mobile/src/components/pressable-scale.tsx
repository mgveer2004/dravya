import { useState, type ReactNode } from "react";
import { Animated, Easing, Pressable, type GestureResponderEvent, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { motion } from "../theme/tokens";

type PressableScaleProps = Omit<PressableProps, "style" | "children"> & {
  children: ReactNode | ((state: { pressed: boolean }) => ReactNode);
  style?: StyleProp<ViewStyle>;
  /** Layered over `style` while pressed (e.g. the darker field-emerald fill). */
  pressedStyle?: StyleProp<ViewStyle>;
  /** Style of the outer Pressable (hit area), e.g. for `flex: 1` tiles. */
  containerStyle?: StyleProp<ViewStyle>;
};

const PRESSED_SCALE = 0.98;
const PRESSED_OPACITY = 0.9;

/** Pressable with the design system's tactile feedback: 100ms scale to 0.98 and opacity 0.9, on the native thread. */
export function PressableScale({ children, style, pressedStyle, containerStyle, onPressIn, onPressOut, disabled, ...rest }: PressableScaleProps) {
  const [progress] = useState(() => new Animated.Value(0));

  const animate = (to: number) =>
    Animated.timing(progress, { toValue: to, duration: motion.press, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();

  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [1, PRESSED_SCALE] });
  const opacity = progress.interpolate({ inputRange: [0, 1], outputRange: [1, PRESSED_OPACITY] });

  return (
    <Pressable
      disabled={disabled}
      onPressIn={(e: GestureResponderEvent) => {
        animate(1);
        onPressIn?.(e);
      }}
      onPressOut={(e: GestureResponderEvent) => {
        animate(0);
        onPressOut?.(e);
      }}
      style={containerStyle}
      {...rest}
    >
      {({ pressed }) => (
        <Animated.View style={[style, pressed && pressedStyle, { transform: [{ scale }], opacity }]}>
          {typeof children === "function" ? children({ pressed }) : children}
        </Animated.View>
      )}
    </Pressable>
  );
}
