import Ionicons from "@expo/vector-icons/Ionicons";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { AdHocActionMode, AdHocCandidate, AdHocFeedback } from "../ad-hoc-picker";
import { GoButton } from "./go-button";

type Props = {
  candidate: AdHocCandidate;
  mode: AdHocActionMode;
  busy: boolean;
  /** Another row is being added: this row waits. */
  locked: boolean;
  feedback: AdHocFeedback | null;
  onAdd: (candidate: AdHocCandidate) => unknown;
  onRevisit: (stopId: string, label: string) => unknown;
};

/** One addable doctor / chemist: name, place, distance, `Add & Go` / `Add to Queue`, and any refusal right under it. */
export function AdHocCandidateRow({ candidate, mode, busy, locked, feedback, onAdd, onRevisit }: Props) {
  const add = useSinglePress(() => onAdd(candidate));
  const field = mode.variant === "field";
  const inactive = busy || locked;

  return (
    <View style={styles.wrapper}>
      <View style={styles.row}>
        <View style={styles.icon}>
          <Ionicons name={candidate.isChemist ? "storefront-outline" : "medkit-outline"} size={18} color={colors.field.primary} />
        </View>
        <View style={styles.text}>
          <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {candidate.name}
          </Text>
          {candidate.detail ? (
            <Text style={styles.detail} numberOfLines={1}>
              {candidate.detail}
            </Text>
          ) : null}
          {candidate.distanceLabel ? <Text style={styles.distance}>{candidate.distanceLabel}</Text> : null}
        </View>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={`${mode.label}, ${candidate.name}`}
          accessibilityState={{ disabled: inactive, busy }}
          disabled={inactive}
          hitSlop={4}
          onPress={add}
          style={[styles.action, field ? styles.actionField : styles.actionTint, locked && !busy && styles.actionLocked]}
          pressedStyle={field ? styles.actionFieldPressed : styles.actionTintPressed}
        >
          {busy ? (
            <ActivityIndicator size="small" color={field ? colors.field.onPrimary : colors.field.bronze} />
          ) : (
            <Text style={[styles.actionLabel, { color: field ? colors.field.onPrimary : colors.field.bronze }]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {mode.label}
            </Text>
          )}
        </PressableScale>
      </View>

      {feedback?.kind === "SKIPPED_EARLIER" ? (
        <View style={[styles.note, styles.noteAmber]} accessibilityRole="alert">
          <Ionicons name="return-up-back-outline" size={16} color={colors.status.warning.fg} />
          <Text style={[styles.noteText, { color: colors.status.warning.fg }]}>{feedback.message}</Text>
          {feedback.canRevisit ? <GoButton label="Revisit Now" targetLabel={candidate.name} onPress={() => onRevisit(feedback.stopId, candidate.name)} /> : null}
        </View>
      ) : null}
      {feedback?.kind === "BLOCKED" ? (
        <View style={[styles.note, styles.noteMuted]} accessibilityRole="alert">
          <Ionicons name="information-circle-outline" size={16} color={colors.textSecondary} />
          <Text style={[styles.noteText, { color: colors.textSecondary }]}>{feedback.message}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.xs, paddingVertical: spacing.xs, borderBottomWidth: 1, borderBottomColor: colors.border },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  icon: { width: 36, height: 36, borderRadius: radii.pill, alignItems: "center", justifyContent: "center", backgroundColor: colors.field.primaryTint },
  text: { flex: 1, minWidth: 0 },
  name: { ...typography.bodyStrong, color: colors.text },
  detail: { ...typography.caption, color: colors.textMuted },
  distance: { ...typography.micro, ...tabularNums, color: colors.textSecondary },
  action: { height: 40, minWidth: 96, paddingHorizontal: spacing.sm, borderRadius: radii.sm, alignItems: "center", justifyContent: "center", borderWidth: 1 },
  actionField: { backgroundColor: colors.field.primary, borderColor: colors.field.primary },
  actionFieldPressed: { backgroundColor: colors.field.primaryPressed, borderColor: colors.field.primaryPressed },
  actionTint: { backgroundColor: colors.field.control, borderColor: colors.field.controlBorder },
  actionTintPressed: { backgroundColor: colors.field.controlBorder },
  actionLocked: { opacity: 0.55 },
  actionLabel: { ...typography.label, fontWeight: "700" },
  note: { flexDirection: "row", alignItems: "center", gap: spacing.xs, padding: spacing.sm, borderRadius: radii.md, borderWidth: 1 },
  noteAmber: { backgroundColor: colors.status.warning.bg, borderColor: colors.status.warning.border },
  noteMuted: { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
  noteText: { ...typography.bodyStrong, flex: 1 },
});
