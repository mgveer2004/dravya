import Ionicons from "@expo/vector-icons/Ionicons";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, shadows, spacing, touchTarget, typography } from "../../../theme/tokens";
import type { ActivityEntity } from "../activity-logs-helpers";
import { typeLabel } from "../screen-model";
import { EntityTypePill } from "./entity-type-pill";

type EntityRowProps = { entity: ActivityEntity; onOpen: (entity: ActivityEntity) => void };

/** Name, type pill, Micro-Area and specialty / customer (or link tier) line; tapping opens the full-screen Activity Log. */
export const EntityRow = memo(function EntityRow({ entity, onOpen }: EntityRowProps) {
  const subtitle = [entity.microAreaName, entity.detail].filter((part): part is string => !!part).join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${entity.name}, ${typeLabel(entity.kind)}, ${subtitle}. Open activity log`}
      onPress={() => onOpen(entity)}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <View style={[styles.icon, entity.kind === "doctor" ? styles.iconDoctor : styles.iconChemist]}>
        <Ionicons name={entity.kind === "doctor" ? "medkit-outline" : "storefront-outline"} size={18} color={entity.kind === "doctor" ? colors.status.info.fg : colors.goldText} />
      </View>
      <View style={styles.texts}>
        <View style={styles.nameRow}>
          <Text style={styles.name} numberOfLines={2} maxFontSizeMultiplier={fontScale.header}>
            {entity.name}
          </Text>
          <EntityTypePill kind={entity.kind} />
        </View>
        <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {subtitle}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.chevronMuted} />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    minHeight: touchTarget.min + spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.row,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    backgroundColor: colors.surface,
    ...shadows.card,
  },
  rowPressed: { backgroundColor: colors.surfaceTint },
  icon: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  iconDoctor: { backgroundColor: colors.status.info.bg, borderColor: colors.status.info.border },
  iconChemist: { backgroundColor: colors.goldBadge, borderColor: colors.goldBorder },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  name: { ...typography.cardTitle, color: colors.text, flexShrink: 1, minWidth: 0 },
  subtitle: { ...typography.caption, color: colors.textSecondary, flexShrink: 1 },
});
