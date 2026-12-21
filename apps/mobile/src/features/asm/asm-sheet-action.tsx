import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { PressableScale } from "../../components/pressable-scale";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../theme/tokens";

type SheetActionProps = {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  description?: string;
  /** `danger` tints Suspend / Unassign with the error palette. */
  tone?: "default" | "danger";
  disabled?: boolean;
  onPress: () => void;
};

/** One tappable row in an ASM manage sheet: icon badge, label, optional one-line description, chevron. */
export function SheetAction({ icon, label, description, tone = "default", disabled = false, onPress }: SheetActionProps) {
  const danger = tone === "danger";
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={description}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.row, danger && styles.rowDanger, disabled && styles.rowDisabled]}
    >
      <View style={[styles.icon, danger && styles.iconDanger]}>
        <Ionicons name={icon} size={20} color={danger ? colors.status.error.fg : colors.goldText} />
      </View>
      <View style={styles.texts}>
        <Text style={[styles.label, danger && styles.labelDanger]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {label}
        </Text>
        {description ? (
          <Text style={styles.description} numberOfLines={2} maxFontSizeMultiplier={fontScale.header}>
            {description}
          </Text>
        ) : null}
      </View>
      <Ionicons name="chevron-forward" size={16} color={colors.chevronMuted} />
    </PressableScale>
  );
}

type SheetConfirmProps = {
  message: string;
  points?: readonly string[];
  confirmLabel: string;
  tone?: "default" | "danger";
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
};

/** The confirmation step inside a sheet: plain-language consequence, optional numbered points, Cancel + action. */
export function SheetConfirm({ message, points, confirmLabel, tone = "default", busy, error, onCancel, onConfirm }: SheetConfirmProps) {
  return (
    <View style={styles.confirm}>
      <Text style={styles.message} maxFontSizeMultiplier={fontScale.header}>
        {message}
      </Text>
      {points && points.length > 0 ? (
        <View style={styles.points}>
          {points.map((point, index) => (
            <View key={point} style={styles.point}>
              <View style={styles.pointBadge}>
                <Text style={styles.pointIndex} maxFontSizeMultiplier={fontScale.header}>
                  {index + 1}
                </Text>
              </View>
              <Text style={styles.pointText} maxFontSizeMultiplier={fontScale.header}>
                {point}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {error ? (
        <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite" maxFontSizeMultiplier={fontScale.header}>
          {error}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button label="Cancel" variant="secondary" onPress={onCancel} disabled={busy} containerStyle={styles.flex} />
        <Button label={confirmLabel} variant={tone === "danger" ? "danger" : "primary"} onPress={onConfirm} loading={busy} containerStyle={styles.flex} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: touchTarget.comfortable + spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  rowDanger: { backgroundColor: colors.status.error.bg, borderColor: colors.status.error.border },
  rowDisabled: { opacity: 0.5 },
  icon: {
    width: touchTarget.min - spacing.xxs,
    height: touchTarget.min - spacing.xxs,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  iconDanger: { backgroundColor: colors.surface, borderColor: colors.status.error.border },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  label: { ...typography.bodyStrong, color: colors.text },
  labelDanger: { color: colors.status.error.fg },
  description: { ...typography.caption, color: colors.textSecondary },
  confirm: { gap: spacing.sm },
  message: { ...typography.body, color: colors.text },
  points: { gap: spacing.xs },
  point: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  pointBadge: {
    width: 22,
    height: 22,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  pointIndex: { ...typography.micro, color: colors.goldText },
  pointText: { ...typography.body, color: colors.textSecondary, flex: 1 },
  error: { ...typography.caption, color: colors.status.error.fg },
  actions: { flexDirection: "row", gap: spacing.xs, marginTop: spacing.xxs },
});
