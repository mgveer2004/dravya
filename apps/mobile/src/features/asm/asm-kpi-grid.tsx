import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { PressableScale } from "../../components/pressable-scale";
import { visitsMetCaption, type AsmHomeView } from "../../home/asm-home-state";
import { colors, fontScale, radii, shadows, spacing, tabularNums, typography } from "../../theme/tokens";

/** At or above this width the four tiles sit in one row (tablets, foldables open). */
const WIDE_LAYOUT_DP = 600;

type AsmKpiGridProps = {
  view: AsmHomeView;
  onActiveMrs: () => void;
  onVisits: () => void;
  onPob: () => void;
  onEod: () => void;
};

const ratio = (done: number, total: number) => `${done} / ${total}`;

/** 2 x 2 interactive KPI tiles (1 x 4 on wide screens). Yesterday's snapshot shows em dashes, never stale "today" numbers. */
export function AsmKpiGrid({ view, onActiveMrs, onVisits, onPob, onEod }: AsmKpiGridProps) {
  const { width } = useWindowDimensions();
  const tileBasis = width >= WIDE_LAYOUT_DP ? "22%" : "46%";
  const { activeMrs, visitsToday, pobToday, eod } = view.kpi;

  return (
    <View style={styles.grid}>
      <Tile
        basis={tileBasis}
        icon="people-outline"
        label="Active MRs"
        value={activeMrs ? ratio(activeMrs.onRoute, activeMrs.total) : "—"}
        caption={activeMrs?.caption ?? "on route right now"}
        onPress={onActiveMrs}
      />
      <Tile
        basis={tileBasis}
        icon="medkit-outline"
        label="Visits Met"
        value={visitsToday ? ratio(visitsToday.met, visitsToday.planned) : "—"}
        caption={visitsMetCaption(visitsToday)}
        onPress={onVisits}
      />
      <Tile basis={tileBasis} icon="cash-outline" label="Today's POB" value={pobToday.value} caption={pobToday.caption} onPress={onPob} />
      <Tile
        basis={tileBasis}
        icon="document-text-outline"
        label="EOD Reports"
        value={eod ? ratio(eod.submitted, eod.submitted + eod.pending) : "—"}
        caption={eod ? `${eod.pending} pending today` : "submitted today"}
        onPress={onEod}
      />
    </View>
  );
}

type TileProps = {
  basis: "22%" | "46%";
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
  caption: string;
  onPress: () => void;
};

function Tile({ basis, icon, label, value, caption, onPress }: TileProps) {
  return (
    <PressableScale accessibilityLabel={`${label}: ${value}. ${caption}`} onPress={onPress} containerStyle={[styles.tileWrap, { flexBasis: basis }]} style={styles.tile}>
      <View style={styles.topRow}>
        <View style={styles.iconBadge}>
          <Ionicons name={icon} size={18} color={colors.goldText} />
        </View>
        <Ionicons name="chevron-forward" size={16} color={colors.chevronMuted} />
      </View>
      <Text style={styles.value} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={fontScale.kpi}>
        {value}
      </Text>
      <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
        {label}
      </Text>
      <Text style={styles.caption} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
        {caption}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  tileWrap: { flexGrow: 1, minWidth: 0 },
  tile: {
    padding: 14,
    gap: 2,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    ...shadows.card,
  },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: spacing.xs },
  iconBadge: { width: 32, height: 32, borderRadius: 10, backgroundColor: colors.goldBadge, alignItems: "center", justifyContent: "center" },
  value: { ...typography.kpi, ...tabularNums, color: colors.text },
  label: { ...typography.bodyStrong, color: colors.text },
  caption: { ...typography.caption, color: colors.textSecondary },
});
