import Ionicons from "@expo/vector-icons/Ionicons";
import { useCallback, useMemo, useState } from "react";
import { Animated, Easing, PanResponder, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, touchTarget } from "../../../theme/tokens";
import { createPressGate } from "../../../utils/press-gate";
import { cycleIndex, swipeStep, switcherLabel, type PairChemist } from "../entries";
import { LINK_TIER_LABEL, microAreaLabel } from "../models";
import { ChemistCornerBadge, LinkTierTag, PendingDot } from "./entity-badges";
import { EntityIconBadge } from "./entity-icons";
import type { OpenProfile } from "./directory-cards";

const SLIDE_DP = 18;
const OUT_MS = 110;
const IN_MS = 170;

/** Only a clearly horizontal drag claims the gesture, so taps still open the profile and vertical drags still scroll. */
const isHorizontalDrag = (dx: number, dy: number) => Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.5;

/**
 * Chemist half of a Linked Pair card. With 2+ linked chemists the `+N` pill (or a horizontal swipe) slides the next
 * linked chemist into place, Primary -> Secondary -> Territory -> Primary; tapping the zone opens whichever chemist is
 * currently visible.
 */
export function PairChemistZone({
  chemists,
  onOpen,
  approvalPendingLabel = "Pending approval",
}: {
  chemists: readonly PairChemist[];
  onOpen: OpenProfile;
  approvalPendingLabel?: string;
}) {
  const count = chemists.length;
  const [index, setIndex] = useState(0);
  const visibleIndex = index < count ? index : 0;
  const chemist = chemists[visibleIndex]!;
  const [shift] = useState(() => new Animated.Value(0));
  /** One flip at a time: further taps / swipes are dropped until the slide-out + slide-in has finished. */
  const [flipGate] = useState(() => createPressGate({ cooldownMs: OUT_MS + IN_MS }));

  const flip = useCallback(
    (step: 1 | -1 | 0) => {
      if (step === 0 || count <= 1) return;
      flipGate.run(() => {
        Animated.timing(shift, { toValue: -step, duration: OUT_MS, easing: Easing.in(Easing.quad), useNativeDriver: true }).start(() => {
          setIndex((current) => cycleIndex(current < count ? current : 0, count, step));
          shift.setValue(step);
          Animated.timing(shift, { toValue: 0, duration: IN_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
        });
      });
    },
    [count, shift, flipGate],
  );

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_event, gesture) => isHorizontalDrag(gesture.dx, gesture.dy),
        onPanResponderTerminationRequest: () => false,
        onPanResponderRelease: (_event, gesture) => flip(swipeStep(gesture.dx, gesture.dy)),
      }),
    [flip],
  );

  const label = switcherLabel(visibleIndex, count);
  const pending = chemist.isPending || chemist.localSync !== null;
  const animatedStyle = {
    opacity: shift.interpolate({ inputRange: [-1, 0, 1], outputRange: [0, 1, 0] }),
    transform: [{ translateX: shift.interpolate({ inputRange: [-1, 0, 1], outputRange: [-SLIDE_DP, 0, SLIDE_DP] }) }],
  };
  const onSwitch = (event: GestureResponderEvent) => {
    event.stopPropagation();
    flip(1);
  };

  return (
    <View style={styles.wrap} {...(count > 1 ? pan.panHandlers : {})}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open chemist profile, ${chemist.name}${count > 1 ? `, ${LINK_TIER_LABEL[chemist.linkTier]} chemist ${visibleIndex + 1} of ${count}` : ""}`}
        accessibilityActions={count > 1 ? [{ name: "increment", label: "Next linked chemist" }, { name: "decrement", label: "Previous linked chemist" }] : undefined}
        onAccessibilityAction={(event) => flip(event.nativeEvent.actionName === "increment" ? 1 : event.nativeEvent.actionName === "decrement" ? -1 : 0)}
        onPress={() => onOpen({ type: "chemist", id: chemist.id })}
        style={({ pressed }) => [styles.zone, pressed && styles.pressed]}
      >
        <Animated.View style={[styles.body, animatedStyle]}>
          <View style={styles.header}>
            <EntityIconBadge kind="chemist" />
            {chemist.linkTier !== "PRIMARY" ? <LinkTierTag tier={chemist.linkTier} /> : <View style={styles.spacer} />}
            <View style={styles.corner} pointerEvents="none">
              {pending ? <PendingDot label={chemist.localSync ? "Pending sync" : approvalPendingLabel} /> : null}
              <ChemistCornerBadge status={chemist.customerStatus} />
            </View>
          </View>
          <Text style={styles.name} numberOfLines={1}>
            {chemist.name}
          </Text>
          <View style={styles.placeRow}>
            <Text style={styles.place} numberOfLines={1}>
              {microAreaLabel(chemist)}
            </Text>
            {label ? <View style={styles.pillSlot} /> : null}
          </View>
        </Animated.View>
      </Pressable>

      {label ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Show next linked chemist, ${visibleIndex + 1} of ${count}`}
          hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
          onPress={onSwitch}
          style={({ pressed }) => [styles.switcher, pressed && styles.switcherPressed]}
        >
          <Text style={styles.switcherText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {label}
          </Text>
          <Ionicons name="chevron-forward" size={11} color={colors.goldText} />
        </Pressable>
      ) : null}
    </View>
  );
}

const SWITCHER_HEIGHT = 24;

const styles = StyleSheet.create({
  wrap: { flex: 1, minWidth: 0 },
  zone: { flex: 1, paddingVertical: spacing.sm + 2, paddingHorizontal: spacing.sm },
  pressed: { backgroundColor: colors.surfaceTint },
  body: { gap: spacing.xxs },
  header: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 24 },
  spacer: { flex: 1 },
  corner: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 6 },
  name: { fontSize: 14, lineHeight: 19, fontWeight: "600", color: colors.text, marginTop: 2 },
  placeRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: SWITCHER_HEIGHT },
  place: { flexShrink: 1, fontSize: 12, lineHeight: 16, color: colors.textMuted },
  /** Reserves room so the absolutely placed switcher never covers the Micro-Area name. */
  pillSlot: { width: 44 },
  switcher: {
    position: "absolute",
    right: spacing.sm,
    bottom: spacing.sm + 2,
    height: SWITCHER_HEIGHT,
    minWidth: touchTarget.min - 4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.goldBadge,
  },
  switcherPressed: { backgroundColor: colors.tabActivePill },
  switcherText: { fontSize: 11, lineHeight: 14, fontWeight: "700", color: colors.goldText, ...tabularNums },
});
