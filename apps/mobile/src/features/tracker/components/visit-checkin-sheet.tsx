import Ionicons from "@expo/vector-icons/Ionicons";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors, radii, spacing, typography } from "../../../theme/tokens";
import type { PassedSniperRun } from "../submit-visit";
import type { HubRow } from "../view-models";
import { SniperSubmitPanel } from "./sniper-submit-panel";

type Props = {
  row: HubRow;
  facility: string | null;
  /** Visit questionnaire / Shelf Stock Check (Step 4.5). */
  form?: ReactNode;
  onCommit: (run: PassedSniperRun) => Promise<void>;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
};

/** Log Visit page of the Modal Hub: the entity, its form, and the Sniper Ping submit that commits ON_SITE / SUBMITTED_VIA_WATERMARK. */
export function VisitCheckInSheet({ row, facility, form, onCommit, onBusyChange, onDone }: Props) {
  return (
    <View style={styles.wrapper}>
      <View style={styles.entity}>
        <Ionicons name={row.isChemist ? "storefront-outline" : "medkit-outline"} size={20} color={colors.field.primary} />
        <View style={styles.entityText}>
          <Text style={styles.name} numberOfLines={2}>
            {row.name}
          </Text>
          <Text style={styles.detail} numberOfLines={2}>
            {facility ? `${row.typeLabel} · ${facility}` : row.typeLabel}
          </Text>
        </View>
      </View>
      {form ?? (
        <View style={styles.form}>
          <Text style={styles.formTitle}>Confirm your on-site visit check-in</Text>
          <Text style={styles.formText}>Your doorstep location is checked once more before the visit is saved.</Text>
        </View>
      )}
      <SniperSubmitPanel
        pinId={row.pinId}
        entityId={row.entityId}
        purpose="VISIT"
        submitLabel="Confirm & Submit Visit"
        onPassed={onCommit}
        onBusyChange={onBusyChange}
        onDone={onDone}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.md },
  entity: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  entityText: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...typography.heading, color: colors.text },
  detail: { ...typography.caption, color: colors.textSecondary },
  form: { gap: spacing.xxs, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.field.control, borderWidth: 1, borderColor: colors.field.controlBorder },
  formTitle: { ...typography.cardTitle, color: colors.text },
  formText: { ...typography.body, color: colors.textSecondary },
});
