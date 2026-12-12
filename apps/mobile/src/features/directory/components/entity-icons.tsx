import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { StyleSheet, View } from "react-native";
import { colors } from "../../../theme/tokens";

export type EntityKind = "doctor" | "chemist";

/** Doctor: rounded outline stethoscope in burnished gold. Chemist: outline pharmacy storefront in cool indigo. */
const GLYPH = {
  doctor: { name: "stethoscope", color: colors.goldText, fill: colors.surfaceTint, border: colors.goldBorder },
  chemist: { name: "storefront-outline", color: colors.status.info.fg, fill: colors.status.info.bg, border: colors.status.info.border },
} as const satisfies Record<EntityKind, { name: keyof typeof MaterialCommunityIcons.glyphMap; color: string; fill: string; border: string }>;

export function EntityGlyph({ kind, size = 16, color }: { kind: EntityKind; size?: number; color?: string }) {
  return <MaterialCommunityIcons name={GLYPH[kind].name} size={size} color={color ?? GLYPH[kind].color} accessible={false} />;
}

const BADGE_SIZE = { sm: 24, md: 32, lg: 48 } as const;
const GLYPH_SIZE = { sm: 14, md: 18, lg: 26 } as const;

/** Soft squircle micro-badge carrying the entity glyph (cards use `sm`, profile rows `md`, the profile hero `lg`). */
export function EntityIconBadge({ kind, size = "sm" }: { kind: EntityKind; size?: keyof typeof BADGE_SIZE }) {
  const side = BADGE_SIZE[size];
  return (
    <View
      style={[styles.badge, { width: side, height: side, borderRadius: Math.round(side * 0.32), backgroundColor: GLYPH[kind].fill, borderColor: GLYPH[kind].border }]}
      importantForAccessibility="no-hide-descendants"
      accessible={false}
    >
      <EntityGlyph kind={kind} size={GLYPH_SIZE[size]} />
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { alignItems: "center", justifyContent: "center", borderWidth: 1 },
});
