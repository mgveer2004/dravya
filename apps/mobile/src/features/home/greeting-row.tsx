import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { PressableScale } from "../../components/pressable-scale";
import { SheetModal } from "../../components/sheet-modal";
import { colors, fontScale, radii, spacing, typography } from "../../theme/tokens";
import type { AreaPills } from "./area-pills";

type GreetingRowProps = {
  greeting: string;
  name: string;
  areas: AreaPills;
};

/** `Good morning, Name` + `Rooted in Knowledge.` on the left, Area code pill (+N badge opens the full list) on the right. */
export function GreetingRow({ greeting, name, areas }: GreetingRowProps) {
  const [listOpen, setListOpen] = useState(false);
  const interactive = areas.extra > 0;

  return (
    <View style={styles.row}>
      <View style={styles.left}>
        <Text style={styles.greeting} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
          {name ? `${greeting}, ${name}` : greeting}
        </Text>
        <View style={styles.taglineRow}>
          <View style={styles.accentBar} />
          <Text style={styles.tagline} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            Rooted in Knowledge.
          </Text>
        </View>
      </View>

      {areas.primary ? (
        <PressableScale
          disabled={!interactive}
          accessibilityLabel={interactive ? `Area ${areas.primary} and ${areas.extra} more. Tap to view all` : `Area ${areas.primary}`}
          onPress={() => setListOpen(true)}
          containerStyle={styles.pillWrap}
          style={styles.pill}
        >
          <Text style={styles.pillText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {areas.primary}
          </Text>
          {interactive ? (
            <View style={styles.extra}>
              <Text style={styles.extraText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                +{areas.extra}
              </Text>
            </View>
          ) : null}
        </PressableScale>
      ) : null}

      <SheetModal visible={listOpen} title="Your Areas" onClose={() => setListOpen(false)}>
        <View style={styles.list}>
          {areas.all.map((area) => (
            <View key={area.code} style={styles.listRow}>
              <View style={styles.pill}>
                <Text style={styles.pillText} numberOfLines={1}>
                  {area.code}
                </Text>
              </View>
              <Text style={styles.areaName} numberOfLines={1}>
                {area.name}
              </Text>
            </View>
          ))}
        </View>
        <Button label="Close" variant="secondary" onPress={() => setListOpen(false)} />
      </SheetModal>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  left: { flex: 1, flexShrink: 1, minWidth: 0 },
  greeting: { ...typography.display, color: colors.text },
  taglineRow: { flexDirection: "row", alignItems: "center" },
  /** Crimson bar tying the motto to the crimson triangles of the logo. */
  accentBar: { width: 2.5, height: 14, borderRadius: 2, marginRight: 8, backgroundColor: colors.medallionCrimson },
  tagline: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: "500", fontStyle: "italic", color: colors.textSecondary },
  pillWrap: { flexShrink: 0, maxWidth: "42%" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    height: 28,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: colors.status.info.bg,
    borderWidth: 1,
    borderColor: colors.status.info.border,
  },
  pillText: { fontSize: 11, lineHeight: 14, fontWeight: "700", color: colors.status.info.fg, flexShrink: 1 },
  extra: { minWidth: 20, height: 18, paddingHorizontal: 5, borderRadius: radii.pill, backgroundColor: colors.status.info.fg, alignItems: "center", justifyContent: "center" },
  extraText: { fontSize: 11, lineHeight: 14, fontWeight: "700", color: colors.textInverse },
  list: { gap: spacing.xs },
  listRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: 36 },
  areaName: { ...typography.body, color: colors.textSecondary, flex: 1 },
});
