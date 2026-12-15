import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { LinkedChemistView, StopView, VisitPill } from "../home/mr-home-state";
import { colors, radii, shadows, tabularNums, typography, type StatusTone } from "../theme/tokens";
import { Badge } from "./home-ui";

const PLANNED_TONE: StatusTone = { fg: colors.textSecondary, bg: colors.surfaceMuted, border: colors.border };

const STATUS_PILL: Record<VisitPill, { label: string; tone: StatusTone }> = {
  PLANNED: { label: "Planned", tone: PLANNED_TONE },
  ARRIVED: { label: "Arrived", tone: colors.status.info },
  VISITED: { label: "Visited", tone: colors.status.success },
  DID_NOT_MEET: { label: "Did Not Meet", tone: colors.status.warning },
  MR_DIVERTED: { label: "Diverted", tone: colors.status.warning },
  EOD_AUTO_DIVERT: { label: "Not visited", tone: colors.status.warning },
};

function StatusPill({ status }: { status: VisitPill }) {
  const pill = STATUS_PILL[status];
  return (
    <View style={[styles.pill, { backgroundColor: pill.tone.bg, borderColor: pill.tone.border }]}>
      <Text style={[styles.pillText, { color: pill.tone.fg }]} numberOfLines={1}>
        {pill.label}
      </Text>
    </View>
  );
}

function LinkedChemistRow({ chemist }: { chemist: LinkedChemistView }) {
  return (
    <View style={styles.linked} accessibilityLabel={`${chemist.name}, linked chemist, ${STATUS_PILL[chemist.status].label}`}>
      <Ionicons name="link-outline" size={14} color={colors.textMuted} />
      <Text style={styles.linkedName} numberOfLines={1}>
        {chemist.name}
      </Text>
      <StatusPill status={chemist.status} />
    </View>
  );
}

/**
 * One visit on Today's Stop List and Today's Summary. A doctor with linked chemists stays one card; the card
 * expands to show each chemist's name and its own status. Linked chemists start collapsed.
 */
export function StopRow({ stop, expanded = false, onToggle }: { stop: StopView; expanded?: boolean; onToggle?: () => void }) {
  const pill = STATUS_PILL[stop.status];
  const typeLabel = stop.entityType === "DOCTOR" ? "Doctor" : "Chemist";
  const detail = stop.microAreaName ?? typeLabel;
  const linked = stop.linkedChemists.length;
  const expandable = linked > 0 && onToggle !== undefined;
  const linkedLabel = linked > 0 ? `+${linked} linked chemist${linked === 1 ? "" : "s"}` : "";
  const label = `Stop ${stop.sequence}, ${stop.entityName}, ${typeLabel}${stop.customerStatus ? `, ${stop.customerStatus === "NEW" ? "new" : "existing"}` : ""}${stop.microAreaName ? `, ${stop.microAreaName}` : ""}${linkedLabel ? `, ${linkedLabel}` : ""}, ${pill.label}${expandable ? (expanded ? ", expanded" : ", collapsed") : ""}`;

  const body = (
    <>
      <View style={styles.seq}>
        {stop.status === "VISITED" ? <Ionicons name="checkmark" size={16} color={colors.goldText} /> : <Text style={styles.seqText}>{stop.sequence}</Text>}
      </View>
      <View style={styles.body}>
        <Text style={styles.name} numberOfLines={1}>
          {stop.entityName}
        </Text>
        <Text style={styles.detail} numberOfLines={1}>
          {detail}
          {linkedLabel ? ` • ${linkedLabel}` : ""}
          {expandable ? (expanded ? "  ▾" : "  ▸") : ""}
        </Text>
        {stop.customerStatus || stop.adHoc ? (
          <View style={styles.badges}>
            {stop.customerStatus ? <Badge label={stop.customerStatus === "NEW" ? "NEW" : "EXISTING"} tone={stop.customerStatus === "NEW" ? "warning" : "neutral"} /> : null}
            {stop.adHoc ? <Badge label="Ad-hoc" tone="warning" /> : null}
          </View>
        ) : null}
      </View>
      <StatusPill status={stop.status} />
    </>
  );

  return (
    <View style={styles.card}>
      {expandable ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={label}
          onPress={onToggle}
          style={styles.row}
        >
          {body}
        </Pressable>
      ) : (
        <View style={styles.row} accessible accessibilityLabel={label}>
          {body}
        </View>
      )}
      {expanded
        ? stop.linkedChemists.map((chemist) => <LinkedChemistRow key={chemist.targetId} chemist={chemist} />)
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 6 },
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
  linked: {
    marginLeft: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: radii.row,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  linkedName: { ...typography.bodyStrong, color: colors.text, flex: 1, minWidth: 0 },
});
