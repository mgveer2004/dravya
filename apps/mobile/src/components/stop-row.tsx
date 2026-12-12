import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import type { StopView } from "../home/mr-home-state";
import { colors, radii, shadows, tabularNums, typography, type StatusTone } from "../theme/tokens";
import { Badge } from "./home-ui";

const PLANNED_TONE: StatusTone = { fg: colors.textSecondary, bg: colors.surfaceMuted, border: colors.border };

const STATUS_PILL: Record<string, { label: string; tone: StatusTone }> = {
  PLANNED: { label: "Planned", tone: PLANNED_TONE },
  ARRIVED: { label: "Arrived", tone: colors.status.info },
  COMPLETED: { label: "Completed", tone: colors.status.success },
  MR_DIVERTED: { label: "Diverted", tone: colors.status.warning },
  EOD_AUTO_DIVERT: { label: "Not visited", tone: colors.status.warning },
};

/** One stop as Home "Today's Stops" and the Stop List show it: white card, champagne sequence badge, soft status pill. */
export function StopRow({ stop }: { stop: StopView }) {
  const pill = STATUS_PILL[stop.status] ?? STATUS_PILL.PLANNED!;
  const typeLabel = stop.entityType === "DOCTOR" ? "Doctor" : "Chemist";
  const detail = stop.microAreaName ?? typeLabel;
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`Stop ${stop.sequence}, ${stop.entityName}, ${typeLabel}${stop.customerStatus ? `, ${stop.customerStatus === "NEW" ? "new" : "existing"}` : ""}${stop.microAreaName ? `, ${stop.microAreaName}` : ""}, ${pill.label}`}
    >
      <View style={styles.seq}>
        {stop.status === "COMPLETED" ? <Ionicons name="checkmark" size={16} color={colors.goldText} /> : <Text style={styles.seqText}>{stop.sequence}</Text>}
      </View>
      <View style={styles.body}>
        <Text style={styles.name} numberOfLines={1}>
          {stop.entityName}
        </Text>
        <Text style={styles.detail} numberOfLines={1}>
          {detail}
          {stop.linkedChemistCount > 0 ? ` • +${stop.linkedChemistCount} linked chemist${stop.linkedChemistCount === 1 ? "" : "s"}` : ""}
        </Text>
        {stop.customerStatus || stop.adHoc ? (
          <View style={styles.badges}>
            {stop.customerStatus ? <Badge label={stop.customerStatus === "NEW" ? "NEW" : "EXISTING"} tone={stop.customerStatus === "NEW" ? "warning" : "neutral"} /> : null}
            {stop.adHoc ? <Badge label="Ad-hoc" tone="warning" /> : null}
          </View>
        ) : null}
      </View>
      <View style={[styles.pill, { backgroundColor: pill.tone.bg, borderColor: pill.tone.border }]}>
        <Text style={[styles.pillText, { color: pill.tone.fg }]} numberOfLines={1}>
          {pill.label}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderRadius: radii.row,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.card,
  },
  seq: { width: 32, height: 32, borderRadius: radii.pill, backgroundColor: colors.surfaceTint, borderWidth: 1, borderColor: colors.goldBorder, alignItems: "center", justifyContent: "center" },
  seqText: { ...typography.bodyStrong, ...tabularNums, color: colors.goldText },
  body: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...typography.cardTitle, color: colors.text },
  detail: { ...typography.caption, color: colors.textMuted },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 2 },
  pill: { borderWidth: 1, borderRadius: radii.pill, paddingHorizontal: 10, height: 24, justifyContent: "center", flexShrink: 0 },
  pillText: { fontSize: 11, lineHeight: 14, fontWeight: "700" },
});
