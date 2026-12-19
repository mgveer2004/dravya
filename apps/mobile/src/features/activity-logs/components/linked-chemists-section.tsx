import { StyleSheet, Text, View } from "react-native";
import { colors, fontScale, spacing, typography } from "../../../theme/tokens";
import type { ActivityEntity } from "../activity-logs-helpers";
import { EntityRow } from "./entity-row";

type LinkedChemistsSectionProps = { chemists: readonly ActivityEntity[]; onOpen: (chemist: ActivityEntity) => void };

/** A doctor's linked chemists as Activity Log rows; tapping one opens that chemist's own Activity Log. */
export function LinkedChemistsSection({ chemists, onOpen }: LinkedChemistsSectionProps) {
  return (
    <View style={styles.section}>
      <View style={styles.heading}>
        <Text style={styles.title} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
          Linked Chemists
        </Text>
        <Text style={styles.caption} maxFontSizeMultiplier={fontScale.header}>
          {chemists.length}
        </Text>
      </View>
      <View style={styles.rows}>
        {chemists.map((chemist) => (
          <EntityRow key={chemist.key} entity={chemist} onOpen={onOpen} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.xs },
  heading: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: spacing.sm },
  title: { ...typography.heading, color: colors.text, flexShrink: 1 },
  caption: { ...typography.caption, color: colors.textMuted },
  rows: { gap: spacing.xs },
});
