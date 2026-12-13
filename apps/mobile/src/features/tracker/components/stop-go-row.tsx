import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../../theme/tokens";
import type { MapPinCategory, StopOverviewRow } from "../view-models";
import { GoButton } from "./go-button";
import { TrackerPill } from "./tracker-pill";

type Props = {
  row: StopOverviewRow;
  /** Omitted: read-only row (no GO). */
  onGo?: (stopId: string, label: string) => unknown;
};

const SEQ_TONE: Readonly<Record<MapPinCategory, { bg: string; border: string; fg: string }>> = {
  ACTIVE_ARMED: { bg: colors.field.primary, border: colors.field.primary, fg: colors.field.onPrimary },
  UPCOMING_PLANNED: { bg: colors.surfaceMuted, border: colors.border, fg: colors.textSecondary },
  DIVERTED_REVISIT: { bg: colors.field.pinSkippedTint, border: colors.field.pinSkipped, fg: colors.field.pinSkipped },
  COMPLETED: { bg: colors.status.success.bg, border: colors.status.success.border, fg: colors.status.success.fg },
};

/** One stop of today's route: its route number, real name, status (+ Ad-hoc) and, for planned / skipped stops, GO. */
export function StopGoRow({ row, onGo }: Props) {
  const [busy, setBusy] = useState(false);
  const goTarget = row.category === "UPCOMING_PLANNED" || row.category === "DIVERTED_REVISIT";
  const seq = SEQ_TONE[row.category];

  const go = async () => {
    if (!onGo) return;
    setBusy(true);
    try {
      await onGo(row.stopId, row.title);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.row, row.active && styles.rowActive]} accessible={!onGo || !goTarget} accessibilityLabel={`${row.title}, ${row.status.label}`}>
      <View style={[styles.seq, { backgroundColor: seq.bg, borderColor: seq.border }]}>
        <Text style={[styles.seqText, { color: seq.fg }]} maxFontSizeMultiplier={fontScale.kpi}>
          {row.number}
        </Text>
      </View>
      <View style={styles.body}>
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {row.title}
        </Text>
        {row.detail ? (
          <Text style={styles.detail} numberOfLines={1}>
            {row.detail}
          </Text>
        ) : null}
        <View style={styles.pills}>
          <TrackerPill label={row.status.label} tone={row.status.tone} />
          {row.isAdHoc ? <TrackerPill label="Ad-hoc" tone="info" /> : null}
        </View>
      </View>
      {onGo && goTarget ? <GoButton targetLabel={row.title} onPress={go} busy={busy} disabled={!row.canGo} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.row,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  rowActive: { borderColor: colors.field.primaryTintBorder, backgroundColor: colors.field.primaryTint },
  seq: { width: 32, height: 32, borderRadius: radii.pill, alignItems: "center", justifyContent: "center", borderWidth: 1 },
  seqText: { ...typography.bodyStrong, ...tabularNums },
  body: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...typography.cardTitle, color: colors.text },
  detail: { ...typography.caption, color: colors.textMuted },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xxs, marginTop: 2 },
});
