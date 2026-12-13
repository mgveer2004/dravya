import Ionicons from "@expo/vector-icons/Ionicons";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { useEffect, useState } from "react";
import { Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, motion, radii, shadows, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { MapPinDescriptor } from "../view-models";
import { GoButton } from "./go-button";
import { PIN_ICON } from "./pin-icons";
import { TrackerPill } from "./tracker-pill";

type Props = { pin: MapPinDescriptor; bottom: number; onGo: (stopId: string, label: string) => unknown; onClose: () => void };

/** Floating card above the collapsed sheet for the tapped pin: who, where, status, distance, and GO when allowed. */
export function PinPreviewCard({ pin, bottom, onGo, onClose }: Props) {
  const [slide] = useState(() => new Animated.Value(0));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    slide.setValue(0);
    Animated.timing(slide, { toValue: 1, duration: motion.modal, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [pin.key, slide]);

  const go = async () => {
    setBusy(true);
    try {
      await onGo(pin.stopId, pin.label);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Animated.View
      style={[styles.card, { bottom, opacity: slide, transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }] }]}
      accessibilityLiveRegion="polite"
    >
      <View style={styles.header}>
        <View style={styles.icon}>
          <MaterialCommunityIcons name={PIN_ICON[pin.kind]} size={18} color={colors.field.primary} />
        </View>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={2} maxFontSizeMultiplier={fontScale.header}>
            {pin.label}
          </Text>
          {pin.detail ? (
            <Text style={styles.detail} numberOfLines={1}>
              {pin.detail}
            </Text>
          ) : null}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Close preview" onPress={onClose} hitSlop={8} style={styles.close}>
          <Ionicons name="close" size={20} color={colors.textMuted} />
        </Pressable>
      </View>

      <View style={styles.footer}>
        <View style={styles.meta}>
          <TrackerPill label={pin.sublabel} tone={pin.tone} />
          {pin.isAdHoc ? <TrackerPill label="Ad-hoc" tone="info" /> : null}
          {pin.distanceLabel ? (
            <Text style={styles.distance} numberOfLines={1}>
              {pin.distanceLabel}
            </Text>
          ) : null}
        </View>
        {pin.canGoNow ? <GoButton targetLabel={pin.label} onPress={go} busy={busy} /> : null}
      </View>
      {pin.goBlockedReason ? (
        <View style={styles.hint}>
          <Ionicons name="lock-closed-outline" size={14} color={colors.field.bronze} />
          <Text style={styles.hintText}>{pin.goBlockedReason}</Text>
        </View>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    position: "absolute",
    left: spacing.sm,
    right: spacing.sm,
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderModal,
    ...shadows.modal,
  },
  header: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  icon: {
    width: 36,
    height: 36,
    borderRadius: radii.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.field.primaryTint,
    borderWidth: 1,
    borderColor: colors.field.primaryTintBorder,
  },
  headerText: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...typography.heading, color: colors.text },
  detail: { ...typography.caption, color: colors.textSecondary },
  close: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  footer: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  meta: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: spacing.xs },
  distance: { ...typography.caption, ...tabularNums, color: colors.textSecondary },
  hint: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.sm,
    backgroundColor: colors.field.control,
    borderWidth: 1,
    borderColor: colors.field.controlBorder,
  },
  hintText: { ...typography.caption, color: colors.field.bronze, flexShrink: 1 },
});
