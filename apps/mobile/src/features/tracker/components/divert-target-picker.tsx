import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import type { DivertTargetOption } from "../view-models";
import { TrackerPill } from "./tracker-pill";

type Props = {
  options: readonly DivertTargetOption[];
  /** "Decide later" is listed only when no untouched planned stop is left. */
  allowNoTarget: boolean;
  value: string | null;
  onChange: (stopId: string | null) => void;
  disabled?: boolean;
};

const LABEL = "Next stop to go to";

/** Radio cards for where the MR heads after diverting: any planned stop, any skipped stop, or (when none planned) later. */
export function DivertTargetPicker({ options, allowNoTarget, value, onChange, disabled = false }: Props) {
  return (
    <View style={styles.wrapper} pointerEvents={disabled ? "none" : "auto"}>
      <Text style={styles.label} maxFontSizeMultiplier={fontScale.header}>
        {LABEL}
      </Text>
      <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel={LABEL}>
        {options.map((option) => (
          <TargetCard key={option.stopId} selected={option.stopId === value} onPress={() => onChange(option.stopId)} title={option.label} detail={option.detail}>
            <TrackerPill label={option.badge.label} tone={option.badge.tone} />
            {option.isAdHoc ? <TrackerPill label="Ad-hoc" tone="info" /> : null}
          </TargetCard>
        ))}
        {allowNoTarget ? (
          <TargetCard selected={value === null} onPress={() => onChange(null)} title="Decide later (no target)" detail="Pick your next stop from Today's Stops" />
        ) : null}
      </View>
    </View>
  );
}

type CardProps = { selected: boolean; onPress: () => void; title: string; detail: string; children?: ReactNode };

function TargetCard({ selected, onPress, title, detail, children }: CardProps) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={detail ? `${title}, ${detail}` : title}
      onPress={onPress}
      style={({ pressed }) => [styles.card, selected && styles.cardSelected, pressed && styles.pressed]}
    >
      <View style={[styles.radio, selected && styles.radioSelected]}>{selected ? <View style={styles.radioDot} /> : null}</View>
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {title}
        </Text>
        {detail ? (
          <Text style={styles.detail} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      {children ? <View style={styles.pills}>{children}</View> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.xs },
  label: { ...typography.label, color: colors.textSecondary },
  list: { gap: spacing.xs },
  card: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.row,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  cardSelected: { borderColor: colors.field.primary, backgroundColor: colors.field.primaryTint },
  pressed: { opacity: 0.85 },
  radio: {
    width: 20,
    height: 20,
    borderRadius: radii.pill,
    borderWidth: 2,
    borderColor: colors.borderInput,
    alignItems: "center",
    justifyContent: "center",
  },
  radioSelected: { borderColor: colors.field.primary },
  radioDot: { width: 10, height: 10, borderRadius: radii.pill, backgroundColor: colors.field.primary },
  text: { flex: 1, minWidth: 0 },
  title: { ...typography.bodyStrong, color: colors.text },
  detail: { ...typography.caption, color: colors.textMuted },
  pills: { flexDirection: "row", gap: spacing.xxs, flexShrink: 0 },
});
