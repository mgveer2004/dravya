import Ionicons from "@expo/vector-icons/Ionicons";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Button } from "../../components/button";
import { Badge } from "../../components/home-ui";
import { PressableScale } from "../../components/pressable-scale";
import { SheetModal } from "../../components/sheet-modal";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../theme/tokens";
import type { AsmZoneArea, AsmZoneSummary } from "./asm-areas";

/** The list scrolls past this share of the window, so 2 or 20 areas both fit small phones and tablets. */
const LIST_MAX_HEIGHT_FRACTION = 0.65;

type AsmAreasDropdownProps = {
  visible: boolean;
  zone: AsmZoneSummary;
  onClose: () => void;
  /** Footer CTA: the caller closes the sheet and opens Territory & Handovers. */
  onManageTerritories: () => void;
};

/**
 * Assigned Areas sheet behind the Home zone pill: every Area per zone with its MR, or Vacant. It makes no request and
 * does not navigate itself; the footer hands off to the caller.
 */
export function AsmAreasDropdown({ visible, zone, onClose, onManageTerritories }: AsmAreasDropdownProps) {
  const { height } = useWindowDimensions();
  const multiZone = zone.groups.length > 1;

  return (
    <SheetModal
      visible={visible}
      title={multiZone ? "Assigned Areas" : zone.primaryZoneLabel}
      onClose={onClose}
      headerRight={
        <View style={styles.headerRight}>
          <View style={styles.countPill}>
            <Text style={styles.countText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {zone.totalAreas} {zone.totalAreas === 1 ? "area" : "areas"}
            </Text>
          </View>
          <PressableScale accessibilityLabel="Close assigned areas" onPress={onClose} hitSlop={4} style={styles.close}>
            <Ionicons name="close" size={22} color={colors.text} />
          </PressableScale>
        </View>
      }
    >
      {zone.totalAreas === 0 ? (
        <Text style={styles.empty}>No areas assigned to this zone yet.</Text>
      ) : (
        <ScrollView style={[styles.list, { maxHeight: Math.round(height * LIST_MAX_HEIGHT_FRACTION) }]} contentContainerStyle={styles.listContent}>
          {zone.groups.map((group) => (
            <View key={group.zoneId}>
              {multiZone ? (
                <Text style={styles.section} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                  {group.regionName ? `${group.zoneLabel} · ${group.regionName}` : group.zoneLabel}
                </Text>
              ) : null}
              {group.areas.length === 0 ? <Text style={styles.empty}>No areas yet.</Text> : null}
              {group.areas.map((area, index) => (
                <AreaRow key={area.id} area={area} divider={index > 0} />
              ))}
            </View>
          ))}
        </ScrollView>
      )}
      <View style={styles.footer}>
        <Button
          label="Manage Territories"
          variant="secondary"
          trailingIcon="arrow-forward"
          accessibilityHint="Opens Territory & Handovers"
          onPress={onManageTerritories}
        />
      </View>
    </SheetModal>
  );
}

function AreaRow({ area, divider }: { area: AsmZoneArea; divider: boolean }) {
  const vacant = area.needsMr || !area.mrName;
  const status = vacant ? "Vacant" : (area.mrName ?? "");
  return (
    <View
      style={[styles.row, divider && styles.rowDivider]}
      accessible
      accessibilityLabel={`${area.name}${area.code ? `, code ${area.code}` : ""}. ${vacant ? "Vacant, no MR assigned" : `MR ${status}`}`}
    >
      <View style={styles.rowText}>
        <Text style={styles.areaName} numberOfLines={1}>
          {area.name}
        </Text>
        {area.code ? (
          <Text style={styles.areaCode} numberOfLines={1}>
            {area.code}
          </Text>
        ) : null}
      </View>
      <View style={styles.status}>
        <Badge label={status} tone={vacant ? "warning" : "success"} icon={vacant ? "alert-circle-outline" : "person-outline"} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  headerRight: { flexDirection: "row", alignItems: "center", gap: spacing.xxs, flexShrink: 0 },
  countPill: {
    paddingHorizontal: spacing.xs,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.tabActivePill,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  countText: { ...typography.label, color: colors.goldText },
  close: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginRight: -spacing.xs },
  list: { flexGrow: 0 },
  listContent: { gap: spacing.sm, paddingBottom: spacing.xs },
  section: { ...typography.eyebrow, color: colors.goldText, paddingTop: spacing.xs, paddingBottom: spacing.xxs },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: 52, paddingVertical: spacing.xs },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.hairlineWarm },
  rowText: { flex: 1, minWidth: 0 },
  areaName: { ...typography.bodyStrong, color: colors.text },
  areaCode: { ...typography.caption, color: colors.textMuted, letterSpacing: 0.3 },
  status: { flexShrink: 1, maxWidth: "48%", alignItems: "flex-end" },
  empty: { ...typography.body, color: colors.textMuted, paddingVertical: spacing.xs },
  footer: { paddingTop: spacing.xs, borderTopWidth: 1, borderTopColor: colors.hairlineWarm },
});
