import type { ChemistLinkTier } from "@dravya/shared";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import { LINK_TIER_LABEL as TIER_LABEL, tierChoices } from "../tiered-links";

type Props = { value: ChemistLinkTier; primaryAllowed: boolean; onChange: (tier: ChemistLinkTier) => void; partnerName: string };

/** Compact 3-pill tier selector. Primary is greyed out when the doctor already has an active Primary chemist. */
export function TierPills({ value, primaryAllowed, onChange, partnerName }: Props) {
  return (
    <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel={`Link tier for ${partnerName}`}>
      {tierChoices(primaryAllowed).map(({ tier, enabled }) => {
        const selected = tier === value;
        return (
          <Pressable
            key={tier}
            accessibilityRole="radio"
            accessibilityState={{ selected, disabled: !enabled }}
            accessibilityLabel={TIER_LABEL[tier]}
            disabled={!enabled}
            hitSlop={6}
            onPress={() => onChange(tier)}
            style={[styles.pill, selected && styles.pillActive, !enabled && styles.pillDisabled]}
          >
            <Text style={[styles.label, selected && styles.labelActive, !enabled && styles.labelDisabled]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {TIER_LABEL[tier]}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: spacing.xs },
  pill: {
    flex: 1,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  pillActive: { backgroundColor: colors.tabActivePill, borderColor: colors.goldBorder },
  pillDisabled: { backgroundColor: colors.surfaceMuted, borderColor: colors.borderDisabled },
  label: { ...typography.label, color: colors.textSecondary },
  labelActive: { color: colors.goldText },
  labelDisabled: { color: colors.textMuted },
});
