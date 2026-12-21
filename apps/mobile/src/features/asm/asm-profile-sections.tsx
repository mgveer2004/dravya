import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { Banner } from "../../components/banner";
import { colors, radii, spacing, typography } from "../../theme/tokens";
import { LivePinPreviewMap } from "../directory/components/live-pin-preview-map";
import { ProfileCard } from "../directory/components/profile-chrome";
import type { AsmPinView, AsmProfileStatus, AsmTerritoryRow } from "./asm-directory";

/** Approval status line, who submitted the entry and, for a rejected one, the reason the reviewer gave. */
export function AsmApprovalCard({ meta }: { meta: AsmProfileStatus }) {
  return (
    <ProfileCard title="Approval">
      <Banner tone={meta.tone} title={meta.label} message={meta.detail} />
      {meta.submittedByLabel ? (
        <View style={styles.row}>
          <Ionicons name="person-circle-outline" size={18} color={colors.textMuted} />
          <Text style={styles.rowText}>{meta.submittedByLabel}</Text>
        </View>
      ) : null}
      {meta.rejectionReason ? (
        <View style={styles.reason} accessible accessibilityLabel={`Rejection reason: ${meta.rejectionReason}`}>
          <Text style={styles.reasonLabel}>Reason</Text>
          <Text style={styles.reasonText}>{meta.rejectionReason}</Text>
        </View>
      ) : null}
    </ProfileCard>
  );
}

/** Zone / Area / Micro-Area rows; a missing value reads as a quiet dash. */
export function AsmTerritoryCard({ rows }: { rows: readonly AsmTerritoryRow[] }) {
  return (
    <ProfileCard title="Territory">
      {rows.map((row) => (
        <View key={row.key} style={styles.territoryRow} accessible accessibilityLabel={`${row.label}: ${row.value ?? "not set"}`}>
          <Text style={styles.territoryLabel}>{row.label}</Text>
          <Text style={styles.territoryValue} numberOfLines={2}>
            {row.value ?? "—"}
          </Text>
        </View>
      ))}
    </ProfileCard>
  );
}

/** Read-only building-level preview of the saved facility pin. */
export function AsmPinCard({ pin }: { pin: AsmPinView | null }) {
  return (
    <ProfileCard title="Pin Location">
      {pin ? (
        <>
          <LivePinPreviewMap pin={pin.pin} />
          <View style={styles.row}>
            <Ionicons name="location-outline" size={16} color={colors.textMuted} />
            <Text style={styles.caption}>{pin.label}</Text>
          </View>
        </>
      ) : (
        <Text style={styles.muted}>No pin saved for this entry yet.</Text>
      )}
    </ProfileCard>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  rowText: { flexShrink: 1, ...typography.body, color: colors.text },
  reason: {
    gap: 2,
    padding: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.hairlineCool,
    backgroundColor: colors.surfaceMuted,
  },
  reasonLabel: { fontSize: 11, lineHeight: 14, fontWeight: "500", color: colors.textMuted },
  reasonText: { ...typography.body, color: colors.text },
  territoryRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: spacing.sm },
  territoryLabel: { ...typography.caption, color: colors.textMuted },
  territoryValue: { flexShrink: 1, ...typography.bodyStrong, color: colors.text, textAlign: "right" },
  caption: { flexShrink: 1, ...typography.caption, color: colors.textSecondary },
  muted: { ...typography.body, color: colors.textSecondary },
});
