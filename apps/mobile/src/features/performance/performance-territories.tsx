import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, radii, shadows, spacing, tabularNums, typography } from "../../theme/tokens";
import type { TerritoryLine } from "./screen-model";

/** POB share of each territory the scorecard actually returned. */
export function PerformanceTerritories({ territories, empty }: { territories: readonly TerritoryLine[]; empty: string | null }) {
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Territory breakdown</Text>
      {empty ? <Text style={styles.empty}>{empty}</Text> : null}
      {territories.map((territory) => (
        <View key={territory.id} style={styles.row} accessibilityLabel={`${territory.name}. ${territory.pobText}. ${territory.subtitle}`}>
          <View style={styles.badge}>
            <Ionicons name="map-outline" size={16} color={colors.goldText} />
          </View>
          <View style={styles.body}>
            <View style={styles.top}>
              <Text style={styles.name} numberOfLines={1}>
                {territory.name}
              </Text>
              <Text style={styles.pob}>{territory.pobText}</Text>
            </View>
            <Text style={styles.subtitle} numberOfLines={1}>
              {territory.subtitle}
            </Text>
            {territory.sharePercent !== null ? (
              <View style={styles.track}>
                <View style={[styles.fill, { width: `${Math.min(territory.sharePercent, 100)}%` }]} />
              </View>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    padding: spacing.md,
    gap: spacing.sm,
    ...shadows.card,
  },
  title: { ...typography.heading, color: colors.text },
  empty: { ...typography.body, color: colors.textMuted },
  row: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  badge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.goldBadge,
    alignItems: "center",
    justifyContent: "center",
  },
  body: { flex: 1, minWidth: 0, gap: 2 },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  name: { ...typography.bodyStrong, color: colors.text, flex: 1 },
  pob: { ...typography.bodyStrong, ...tabularNums, color: colors.text },
  subtitle: { ...typography.caption, color: colors.textMuted },
  track: { height: 6, borderRadius: radii.pill, backgroundColor: colors.sectionSheet, overflow: "hidden", marginTop: spacing.xxs },
  fill: { height: 6, borderRadius: radii.pill, backgroundColor: colors.gold },
});
