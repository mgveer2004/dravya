import Ionicons from "@expo/vector-icons/Ionicons";
import type { Href } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { colors, fontScale, motion, radii, shadows, spacing, touchTarget, typography } from "../../theme/tokens";

type IconName = keyof typeof Ionicons.glyphMap;

export const ASM_MENU_ITEMS: readonly { label: string; icon: IconName; href: Href }[] = [
  { label: "Profile", icon: "person-circle-outline", href: "/(asm)/profile" },
  { label: "Directory", icon: "library-outline", href: "/(asm)/directory" },
  { label: "Territory & Handovers", icon: "git-compare-outline", href: "/(asm)/territories" },
  { label: "EOD Reports", icon: "document-text-outline", href: "/(asm)/eod-reports" },
  { label: "Activity Log", icon: "time-outline", href: "/(asm)/activity-log" },
  { label: "Products", icon: "medkit-outline", href: "/(asm)/products" },
  { label: "My Planner", icon: "calendar-outline", href: "/(asm)/planner" },
];

const DRAWER_MAX_WIDTH = 320;
const DRAWER_WIDTH_FRACTION = 0.78;
const CLOSE_MS = 180;

type AsmMenuDrawerProps = {
  visible: boolean;
  onClose: () => void;
  fullName: string;
  /** The Home zone pill text under the role pill (`BLR-ZONE-1 · 3 areas`); null hides it. */
  subtitle: string | null;
};

/** Right-edge slide-in menu over a fading scrim. Every row closes the drawer first, then opens its screen once. */
export function AsmMenuDrawer({ visible, onClose, fullName, subtitle }: AsmMenuDrawerProps) {
  const open = useGuardedNavigate();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const drawerWidth = Math.min(Math.round(width * DRAWER_WIDTH_FRACTION), DRAWER_MAX_WIDTH);
  const [progress] = useState(() => new Animated.Value(0));
  const closingRef = useRef(false);

  useEffect(() => {
    if (!visible) return;
    closingRef.current = false;
    progress.setValue(0);
    Animated.timing(progress, { toValue: 1, duration: motion.modal, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [visible, progress]);

  const dismiss = (then?: () => void) => {
    if (closingRef.current) return;
    closingRef.current = true;
    Animated.timing(progress, { toValue: 0, duration: CLOSE_MS, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(() => {
      onClose();
      then?.();
    });
  };

  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [drawerWidth, 0] });

  return (
    <Modal visible={visible} transparent animationType="none" statusBarTranslucent onRequestClose={() => dismiss()}>
      <View style={styles.root}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.scrim, { opacity: progress }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => dismiss()} accessibilityRole="button" accessibilityLabel="Close menu" />
        </Animated.View>

        <Animated.View
          accessibilityViewIsModal
          style={[styles.panel, { width: drawerWidth, paddingTop: insets.top + spacing.sm, transform: [{ translateX }] }]}
        >
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.name} numberOfLines={2} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
                {fullName || "—"}
              </Text>
              <View style={styles.rolePill}>
                <Text style={styles.roleText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                  Area Sales Manager
                </Text>
              </View>
              {subtitle ? (
                <Text style={styles.subtitle} numberOfLines={2} maxFontSizeMultiplier={fontScale.header}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
            <PressableScale accessibilityLabel="Close menu" onPress={() => dismiss()} style={styles.close}>
              <Ionicons name="close" size={24} color={colors.text} />
            </PressableScale>
          </View>

          <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.md }} showsVerticalScrollIndicator={false}>
            {ASM_MENU_ITEMS.map((item, index) => (
              <PressableScale
                key={item.label}
                accessibilityLabel={item.label}
                onPress={() => dismiss(() => open(item.href))}
                style={[styles.row, index > 0 && styles.rowDivider]}
              >
                <View style={styles.iconBadge}>
                  <Ionicons name={item.icon} size={20} color={colors.goldText} />
                </View>
                <Text style={styles.rowLabel} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                  {item.label}
                </Text>
                <Ionicons name="chevron-forward" size={16} color={colors.chevronMuted} />
              </PressableScale>
            ))}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: "row", justifyContent: "flex-end" },
  scrim: { backgroundColor: colors.scrim },
  panel: {
    height: "100%",
    backgroundColor: colors.porcelain,
    borderTopLeftRadius: radii.xl,
    borderBottomLeftRadius: radii.xl,
    borderLeftWidth: 1,
    borderColor: colors.borderWarm,
    ...shadows.modal,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    marginBottom: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairlineWarm,
    backgroundColor: colors.headerBand,
  },
  headerText: { flex: 1, minWidth: 0, gap: spacing.xs, paddingTop: spacing.xxs },
  name: { ...typography.title, color: colors.text },
  rolePill: {
    alignSelf: "flex-start",
    paddingHorizontal: spacing.xs,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.tabActivePill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  roleText: { ...typography.label, color: colors.goldText },
  subtitle: { ...typography.caption, color: colors.textSecondary },
  close: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginRight: -spacing.xs },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: 56, paddingHorizontal: spacing.md },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.hairlineWarm },
  iconBadge: { width: 36, height: 36, borderRadius: 12, backgroundColor: colors.goldBadge, alignItems: "center", justifyContent: "center" },
  rowLabel: { ...typography.bodyStrong, color: colors.text, flex: 1, minWidth: 0 },
});
