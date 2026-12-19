import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing, typography } from "../../../theme/tokens";
import type { DetailBadge, DetailFactKey, DetailHeaderView } from "../detail-model";
import { EntityTypePill } from "./entity-type-pill";

const FACT_ICON: Record<DetailFactKey, keyof typeof Ionicons.glyphMap> = {
  clinic: "business-outline",
  specialty: "medkit-outline",
  owner: "person-outline",
  microArea: "location-outline",
  address: "map-outline",
};

const BADGE_TONE: Record<DetailBadge["tone"], { bg: string; border: string; fg: string }> = {
  tier: { bg: colors.surfaceMuted, border: colors.border, fg: colors.textSecondary },
  existing: colors.status.success,
  new: colors.status.error,
};

/** Name, `Doctor` / `Chemist` pill + tier or customer badge, then one icon row per known fact (Clinic, Specialty, ...). */
export function DetailHeaderCard({ header }: { header: DetailHeaderView }) {
  const doctor = header.kind === "doctor";
  return (
    <View style={styles.card}>
      <View style={styles.top}>
        <View style={[styles.icon, doctor ? styles.iconDoctor : styles.iconChemist]}>
          <Ionicons name={doctor ? "medkit-outline" : "storefront-outline"} size={20} color={doctor ? colors.status.info.fg : colors.goldText} />
        </View>
        <View style={styles.titles}>
          <Text style={styles.name} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
            {header.name}
          </Text>
          <View style={styles.pills}>
            <EntityTypePill kind={header.kind} />
            {header.badge ? <Badge badge={header.badge} /> : null}
          </View>
        </View>
      </View>
      {header.facts.length > 0 ? (
        <View style={styles.facts}>
          {header.facts.map((fact) => (
            <View key={fact.key} style={styles.fact} accessible accessibilityLabel={`${fact.label}: ${fact.value}`}>
              <Ionicons name={FACT_ICON[fact.key]} size={15} color={colors.textMuted} style={styles.factIcon} />
              <Text style={styles.factLabel} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {fact.label}
              </Text>
              <Text style={styles.factValue} numberOfLines={fact.key === "address" ? 2 : 3} maxFontSizeMultiplier={fontScale.header}>
                {fact.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Badge({ badge }: { badge: DetailBadge }) {
  const tone = BADGE_TONE[badge.tone];
  return (
    <View style={[styles.badge, { backgroundColor: tone.bg, borderColor: tone.border }]}>
      <Text style={[styles.badgeText, { color: tone.fg }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {badge.label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    backgroundColor: colors.surface,
    ...shadows.card,
  },
  top: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  icon: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  iconDoctor: { backgroundColor: colors.status.info.bg, borderColor: colors.status.info.border },
  iconChemist: { backgroundColor: colors.goldBadge, borderColor: colors.goldBorder },
  titles: { flex: 1, minWidth: 0, gap: spacing.xxs },
  name: { ...typography.title, fontSize: 19, lineHeight: 25, color: colors.text },
  pills: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.xs },
  badge: { flexShrink: 0, minHeight: 22, paddingHorizontal: spacing.xs, borderRadius: radii.pill, borderWidth: 1, justifyContent: "center" },
  badgeText: { ...typography.micro },
  facts: { gap: spacing.xs, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.hairlineWarm },
  fact: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  factIcon: { marginTop: 2 },
  factLabel: { ...typography.caption, color: colors.textMuted, width: 76, marginTop: 2 },
  factValue: { ...typography.bodyStrong, color: colors.text, flex: 1, minWidth: 0 },
});
