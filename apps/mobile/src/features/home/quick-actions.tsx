import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressableScale } from "../../components/pressable-scale";
import { colors, fontScale, shadows } from "../../theme/tokens";
import type { PlannerSubtitle } from "./planner-subtitle";
import { resolveQuickActionDots } from "./quick-actions-model";

type QuickActionsProps = {
  planner: PlannerSubtitle;
  /** Today's EOD report is still pending (shows the crimson dot on EOD Reports). */
  eodPending: boolean;
  onActivityLogs: () => void;
  onPlanner: () => void;
  onPerformance: () => void;
  onEodReports: () => void;
};

/**
 * Full-width warm-stone tonal sheet (no divider line) holding the 2 x 2 grid of white executive tiles. It grows to the
 * bottom of the screen and carries the bottom safe-area + tab bar clearance itself.
 */
export function QuickActions({ planner, eodPending, onActivityLogs, onPlanner, onPerformance, onEodReports }: QuickActionsProps) {
  const insets = useSafeAreaInsets();
  const dots = resolveQuickActionDots({ plannerHasEvent: planner.hasEvent, eodPending });
  return (
    <View style={[styles.sheet, { paddingBottom: insets.bottom + 96 }]}>
      <Text style={styles.title} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
        Quick Actions
      </Text>
      <View style={styles.grid}>
        <Tile icon="time-outline" title="Activity Logs" subtitle="Visit history & forms" onPress={onActivityLogs} />
        <Tile icon="calendar-outline" title="My Planner" subtitle={planner.text} dot={dots.planner} onPress={onPlanner} />
        <Tile icon="trophy-outline" title="Performance" subtitle="Your monthly scorecard" onPress={onPerformance} />
        <Tile icon="document-text-outline" title="EOD Reports" subtitle="Daily summary & status" dot={dots.eod} onPress={onEodReports} />
      </View>
    </View>
  );
}

type TileProps = {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle: string;
  dot?: boolean;
  onPress: () => void;
};

function Tile({ icon, title, subtitle, dot = false, onPress }: TileProps) {
  return (
    <PressableScale accessibilityLabel={dot ? `${title}. Needs attention` : title} onPress={onPress} containerStyle={styles.tileWrap} style={styles.tile}>
      <View style={styles.topRow}>
        <View style={styles.badge}>
          <Ionicons name={icon} size={20} color={colors.goldText} />
          {dot ? <View style={styles.dot} /> : null}
        </View>
        <Ionicons name="chevron-forward" size={16} color={colors.chevronMuted} />
      </View>
      <View style={styles.bottomRow}>
        <Text style={styles.tileTitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {title}
        </Text>
        <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {subtitle}
        </Text>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  sheet: {
    flexGrow: 1,
    marginTop: 20,
    paddingHorizontal: 20,
    paddingTop: 20,
    backgroundColor: colors.sectionSheet,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
  },
  title: { fontSize: 17, lineHeight: 22, fontWeight: "700", letterSpacing: -0.2, color: colors.text, marginBottom: 14 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  tileWrap: { width: "48%", flexGrow: 1, flexBasis: "46%" },
  tile: {
    padding: 16,
    borderRadius: 18,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    ...shadows.card,
  },
  topRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  badge: { width: 38, height: 38, borderRadius: 12, backgroundColor: colors.goldBadge, alignItems: "center", justifyContent: "center" },
  dot: { position: "absolute", top: -2, right: -2, width: 7, height: 7, borderRadius: 4, backgroundColor: colors.medallionCrimson },
  bottomRow: { marginTop: 14, gap: 2 },
  tileTitle: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: colors.text },
  subtitle: { fontSize: 12.5, lineHeight: 17, fontWeight: "400", color: colors.textSecondary },
});
