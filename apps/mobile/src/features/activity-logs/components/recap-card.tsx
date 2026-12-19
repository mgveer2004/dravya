import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import type { RecapCardView } from "../screen-model";

type RecapCardProps = { card: RecapCardView; onOlder: () => void; onNewer: () => void };

/**
 * `<  Fri, 18 Dec 2026 · 11:49 PM · Latest · 1 of 8  >` above the visit: `<` steps to an older visit (disabled on
 * the oldest loaded one), `>` to a newer one (disabled on the latest).
 */
export function RecapCard({ card, onOlder, onNewer }: RecapCardProps) {
  const tone = colors.status[card.outcome.tone];
  return (
    <View style={styles.wrap}>
      <View style={styles.nav}>
        <StepButton icon="chevron-back" label="Older visit" enabled={card.canGoOlder} onPress={onOlder} />
        <View style={styles.when} accessible accessibilityLabel={`${card.dateText}, ${card.timeText}, visit ${card.counterText}`} accessibilityLiveRegion="polite">
          <Text style={styles.date} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} maxFontSizeMultiplier={fontScale.header}>
            {card.dateText}
          </Text>
          <View style={styles.metaRow}>
            <Text style={styles.time} maxFontSizeMultiplier={fontScale.header}>
              {card.timeText}
            </Text>
            <View style={styles.counter}>
              <Text style={styles.counterText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {card.counterText}
              </Text>
            </View>
          </View>
        </View>
        <StepButton icon="chevron-forward" label="Newer visit" enabled={card.canGoNewer} onPress={onNewer} />
      </View>

      <View style={styles.body}>
        <View style={[styles.outcome, { backgroundColor: tone.bg, borderColor: tone.border }]}>
          <Text style={[styles.outcomeText, { color: tone.fg }]} maxFontSizeMultiplier={fontScale.header}>
            {card.outcome.label}
          </Text>
        </View>
        <Text style={styles.summary}>{card.summary}</Text>
        {card.note ? (
          <View style={styles.note}>
            <Text style={styles.noteText}>
              <Text style={styles.noteLabel}>Note: </Text>
              {card.note}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function StepButton({ icon, label, enabled, onPress }: { icon: "chevron-back" | "chevron-forward"; label: string; enabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !enabled }}
      disabled={!enabled}
      onPress={onPress}
      style={({ pressed }) => [styles.step, enabled ? styles.stepEnabled : styles.stepDisabled, pressed && styles.stepPressed]}
    >
      <Ionicons name={icon} size={22} color={enabled ? colors.text : colors.chevronMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.sm },
  nav: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    padding: spacing.xxs,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    backgroundColor: colors.surface,
  },
  step: { width: touchTarget.min, height: touchTarget.min, borderRadius: radii.md, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  stepEnabled: { backgroundColor: colors.goldBadge, borderWidth: 1, borderColor: colors.goldBorder },
  stepDisabled: { backgroundColor: colors.surfaceMuted },
  stepPressed: { backgroundColor: colors.surfaceTint },
  when: { flex: 1, minWidth: 0, alignItems: "center", gap: 2 },
  date: { ...typography.heading, color: colors.text, textAlign: "center" },
  metaRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, flexWrap: "wrap", justifyContent: "center" },
  time: { ...typography.label, ...tabularNums, color: colors.textSecondary },
  counter: { minHeight: 22, paddingHorizontal: spacing.xs, justifyContent: "center", borderRadius: radii.pill, backgroundColor: colors.tabActivePill, borderWidth: 1, borderColor: colors.goldBorder },
  counterText: { ...typography.micro, ...tabularNums, color: colors.goldText },
  body: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.hairlineWarm,
    backgroundColor: colors.porcelain,
  },
  outcome: { alignSelf: "flex-start", minHeight: 26, paddingHorizontal: spacing.sm, borderRadius: radii.pill, borderWidth: 1, justifyContent: "center" },
  outcomeText: { ...typography.label },
  summary: { ...typography.body, lineHeight: 22, color: colors.text },
  note: { backgroundColor: colors.status.info.bg, borderRadius: radii.sm, borderWidth: 1, borderColor: colors.status.info.border, padding: spacing.sm },
  noteLabel: { ...typography.bodyStrong, color: colors.status.info.fg },
  noteText: { ...typography.body, lineHeight: 21, color: colors.text },
});
