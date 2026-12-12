import Ionicons from "@expo/vector-icons/Ionicons";
import { Linking, StyleSheet, Text, View } from "react-native";
import { PressableScale } from "../../../components/pressable-scale";
import { useToast } from "../../../components/toast";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, radii, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import type { FieldAction } from "../profile-edit";
import type { ContactAction, ContactRow } from "../profile-view";
import { ProfileCard } from "./profile-chrome";
import { FieldActionControl, NotAdded, QuietNote } from "./profile-field-controls";

const CONTACT_ICON: Record<ContactAction["kind"], keyof typeof Ionicons.glyphMap> = {
  call: "call-outline",
  whatsapp: "logo-whatsapp",
  email: "mail-outline",
};

type Props = {
  actions: readonly ContactAction[];
  rows: readonly ContactRow[];
  onAction: (action: FieldAction) => void;
  /** Quiet line under the rows, e.g. why editing is off for a Pending Sync row. */
  note?: string | null;
};

/**
 * Contact card: 1-tap Call / WhatsApp / Email pills for every safe filled value, then all three channels as rows so a
 * missing one reads `Not added` with `+ Add`, and a filled one carries a quiet edit icon.
 */
export function ContactCard({ actions, rows, onAction, note }: Props) {
  const toast = useToast();
  const open = useSinglePress(async (action: ContactAction) => {
    try {
      await Linking.openURL(action.url);
    } catch {
      toast.show(`No app on this phone can open ${action.label}.`, "info");
    }
  });

  return (
    <ProfileCard title="Contact">
      {actions.length > 0 ? (
        <View style={styles.pills}>
          {actions.map((action) => (
            <PressableScale
              key={action.kind}
              accessibilityRole="button"
              accessibilityLabel={`${action.label} ${action.value}`}
              onPress={() => open(action)}
              containerStyle={styles.flex}
              style={styles.pill}
            >
              <Ionicons name={CONTACT_ICON[action.kind]} size={17} color={colors.goldText} />
              <Text style={styles.pillLabel} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {action.label}
              </Text>
            </PressableScale>
          ))}
        </View>
      ) : null}
      <View>
        {rows.map((row, index) => (
          <View key={row.field} style={[styles.row, index > 0 && styles.rowDivider]}>
            <Ionicons name={CONTACT_ICON[row.kind]} size={16} color={colors.textMuted} />
            <View style={styles.rowText}>
              <Text style={styles.rowLabel} numberOfLines={1}>
                {row.label}
              </Text>
              {row.value ? (
                <Text style={styles.rowValue} numberOfLines={1}>
                  {row.value}
                </Text>
              ) : (
                <NotAdded />
              )}
            </View>
            {row.action ? <FieldActionControl action={row.action} label={row.label} onPress={onAction} /> : null}
          </View>
        ))}
      </View>
      {note ? <QuietNote text={note} /> : null}
    </ProfileCard>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pills: { flexDirection: "row", gap: spacing.xs },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.surface,
  },
  pillLabel: { flexShrink: 1, ...typography.label, fontSize: 13, color: colors.text },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: touchTarget.min + spacing.xs, paddingVertical: spacing.xxs },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.hairlineCool },
  rowText: { flex: 1, flexShrink: 1, gap: 2 },
  rowLabel: { fontSize: 11, lineHeight: 14, fontWeight: "500", color: colors.textMuted },
  rowValue: { ...typography.bodyStrong, color: colors.text, ...tabularNums },
});
