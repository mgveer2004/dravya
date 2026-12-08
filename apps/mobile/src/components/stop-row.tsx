import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import type { StopView } from "../home/mr-home-state";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { Badge, type Tone } from "./home-ui";

const STATUS_BADGE: Record<string, { label: string; tone: Tone } | undefined> = {
  ARRIVED: { label: "Arrived", tone: "info" },
  COMPLETED: { label: "Done", tone: "success" },
  MR_DIVERTED: { label: "Diverted", tone: "warning" },
  EOD_AUTO_DIVERT: { label: "Not visited", tone: "warning" },
};

/** One stop as the Home "Next Up" list and Today's Stop List show it. */
export function StopRow({ stop }: { stop: StopView }) {
  const status = STATUS_BADGE[stop.status];
  const typeLabel = stop.entityType === "DOCTOR" ? "Doctor" : "Chemist";
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`Stop ${stop.sequence}, ${stop.entityName}, ${typeLabel}${stop.customerStatus ? `, ${stop.customerStatus === "NEW" ? "new" : "existing"}` : ""}${stop.microAreaName ? `, ${stop.microAreaName}` : ""}`}
    >
      <View style={[styles.seq, stop.closed && styles.seqDone]}>
        {stop.status === "COMPLETED" ? (
          <Ionicons name="checkmark" size={18} color={colors.onBrand} />
        ) : (
          <Text style={styles.seqText}>{stop.sequence}</Text>
        )}
      </View>
      <View style={styles.body}>
        <Text style={styles.name} numberOfLines={2}>
          {stop.entityName}
        </Text>
        <View style={styles.badges}>
          <Badge label={typeLabel} tone={stop.entityType === "DOCTOR" ? "brand" : "info"} icon={stop.entityType === "DOCTOR" ? "medkit-outline" : "storefront-outline"} />
          {stop.customerStatus ? <Badge label={stop.customerStatus === "NEW" ? "NEW" : "EXISTING"} tone={stop.customerStatus === "NEW" ? "warning" : "slate"} /> : null}
          {stop.adHoc ? <Badge label="Ad-hoc" tone="warning" /> : null}
          {status ? <Badge label={status.label} tone={status.tone} /> : null}
        </View>
        {stop.microAreaName ? (
          <View style={styles.micro}>
            <Ionicons name="location-outline" size={14} color={colors.textMuted} />
            <Text style={styles.microText} numberOfLines={1}>
              {stop.microAreaName}
            </Text>
          </View>
        ) : null}
        {stop.linkedChemistCount > 0 ? (
          <Text style={styles.caption}>
            + {stop.linkedChemistCount} linked chemist{stop.linkedChemistCount === 1 ? "" : "s"}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: spacing.sm,
    alignItems: "flex-start",
    backgroundColor: colors.surfaceMuted,
    borderRadius: radii.md,
    padding: spacing.sm,
  },
  seq: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.brand, alignItems: "center", justifyContent: "center" },
  seqDone: { backgroundColor: colors.success },
  seqText: { color: colors.onBrand, fontWeight: "800", fontSize: 15 },
  body: { flex: 1, minWidth: 0, gap: spacing.xxs },
  name: { ...typography.bodyStrong, color: colors.text },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xxs },
  micro: { flexDirection: "row", alignItems: "center", gap: 4 },
  microText: { ...typography.caption, color: colors.textMuted, flexShrink: 1 },
  caption: { ...typography.caption, color: colors.textMuted },
});
