import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { DravyaLogo } from "../../components/dravya-logo";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../theme/tokens";
import type { AsmZoneSummary } from "./asm-areas";
import { AsmAreasDropdown } from "./asm-areas-dropdown";

type AsmHomeHeaderProps = {
  greeting: string;
  name: string;
  /** Zone pill + Assigned Areas sheet; null (territory not known yet) hides the pill. */
  zone: AsmZoneSummary | null;
  dateLabel: string;
  unread: number;
  onOpenMenu: () => void;
};

/** MR-style top bar on the golden band: brand on the left; Live Map, Alerts and Menu on the right; then the greeting. */
export function AsmHomeHeader({ greeting, name, zone, dateLabel, unread, onOpenMenu }: AsmHomeHeaderProps) {
  const open = useGuardedNavigate();
  const [areasOpen, setAreasOpen] = useState(false);
  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <View style={styles.brand}>
          <DravyaLogo size={34} />
          <Text style={styles.wordmark} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={fontScale.header}>
            DRAVYA HEALTHCARE
          </Text>
        </View>
        <View style={styles.actions}>
          <IconButton icon="navigate-outline" label="Live MR tracking map" onPress={() => open("/(asm)/live-map")} />
          <IconButton
            icon="notifications-outline"
            label={unread > 0 ? `Alerts, ${unread} unread` : "Alerts"}
            badge={unread}
            onPress={() => open("/(asm)/notifications")}
          />
          <IconButton icon="menu-outline" label="Open menu" onPress={onOpenMenu} />
        </View>
      </View>

      <View style={styles.greetingBlock}>
        <View>
          <Text style={styles.greeting} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
            {name ? `${greeting}, ${name}` : greeting}
          </Text>
          <View style={styles.taglineRow}>
            <View style={styles.accentBar} />
            <Text style={styles.tagline} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              Focused on Better Health.
            </Text>
          </View>
        </View>
        <View style={styles.metaRow}>
          {zone ? (
            <PressableScale
              accessibilityLabel={`Your territory: ${zone.pillLabel}. Tap to view assigned areas`}
              onPress={() => setAreasOpen(true)}
              hitSlop={6}
              containerStyle={styles.zonePillWrap}
              style={styles.zonePill}
            >
              <Ionicons name="location-outline" size={14} color={colors.goldText} />
              <Text style={styles.zoneText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {zone.pillLabel}
              </Text>
              <Ionicons name="chevron-down" size={14} color={colors.goldText} />
            </PressableScale>
          ) : null}
          <Text style={styles.date} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {dateLabel}
          </Text>
        </View>
      </View>

      {zone ? (
        <AsmAreasDropdown
          visible={areasOpen}
          zone={zone}
          onClose={() => setAreasOpen(false)}
          onManageTerritories={() => {
            setAreasOpen(false);
            open("/(asm)/territories");
          }}
        />
      ) : null}
    </View>
  );
}

function IconButton({ icon, label, badge = 0, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; badge?: number; onPress: () => void }) {
  return (
    <PressableScale accessibilityLabel={label} onPress={onPress} hitSlop={4} style={styles.iconButton}>
      <Ionicons name={icon} size={23} color={colors.text} />
      {badge > 0 ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText} maxFontSizeMultiplier={1}>
            {badge > 99 ? "99+" : badge}
          </Text>
        </View>
      ) : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.sm },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs, minHeight: touchTarget.min },
  brand: { flexDirection: "row", alignItems: "center", gap: spacing.xs, flexShrink: 1, minWidth: 0 },
  wordmark: { fontSize: 14, lineHeight: 18, fontWeight: "700", letterSpacing: 0.6, color: colors.text, flexShrink: 1 },
  actions: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  iconButton: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  badge: {
    position: "absolute",
    top: 5,
    right: 3,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.medallionCrimson,
    borderWidth: 1.5,
    borderColor: colors.headerBand,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontSize: 10, lineHeight: 12, fontWeight: "800", color: colors.textInverse },
  greetingBlock: { gap: spacing.xs },
  greeting: { ...typography.display, color: colors.text },
  taglineRow: { flexDirection: "row", alignItems: "center" },
  /** Crimson bar tying the motto to the crimson triangles of the logo (same as MR Home). */
  accentBar: { width: 2.5, height: 14, borderRadius: 2, marginRight: 8, backgroundColor: colors.medallionCrimson },
  tagline: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: "500", fontStyle: "italic", color: colors.textSecondary },
  metaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: spacing.xs },
  zonePillWrap: { maxWidth: "78%" },
  zonePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 40,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  zoneText: { ...typography.label, fontWeight: "700", color: colors.goldText, flexShrink: 1 },
  date: { ...typography.caption, color: colors.textSecondary },
});
