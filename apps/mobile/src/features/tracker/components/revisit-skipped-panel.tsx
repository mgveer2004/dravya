import { StyleSheet, Text, View } from "react-native";
import { Button } from "../../../components/button";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, fontScale, spacing, typography } from "../../../theme/tokens";
import type { StopOverviewRow } from "../view-models";
import { StopGoRow } from "./stop-go-row";

type HeaderProps = {
  rows: readonly StopOverviewRow[];
  onGo: (stopId: string, label: string) => unknown;
  onAddStop: () => void;
  onEndRoute: () => void;
};

const plural = (count: number) => (count === 1 ? "1 stop" : `${count} stops`);

/**
 * No stop is armed but skipped (MR_DIVERTED) visits remain, so the day is not done: the first stop with GO stays in
 * the collapsed sheet, the rest are a drag away. End Route is secondary here.
 */
export function RevisitSkippedHeader({ rows, onGo, onAddStop, onEndRoute }: HeaderProps) {
  const add = useSinglePress(onAddStop);
  const end = useSinglePress(onEndRoute);
  const skipped = rows.filter((row) => row.category === "DIVERTED_REVISIT").length;
  const first = rows[0];

  return (
    <View style={styles.header}>
      <View style={styles.titleBlock}>
        <Text style={styles.eyebrow} maxFontSizeMultiplier={fontScale.header}>
          Skipped stops to revisit
        </Text>
        <Text style={styles.title} accessibilityRole="header" numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {skipped > 0 ? `${plural(skipped)} you can go back to` : `${plural(rows.length)} left on today's route`}
        </Text>
      </View>
      {first ? <StopGoRow row={first} onGo={onGo} /> : null}
      <View style={styles.actions}>
        <Button label="Add Stop" variant="tint" leadingIcon="add" onPress={add} containerStyle={styles.flex} dense />
        <Button label="End Route" variant="dangerOutline" leadingIcon="flag-outline" onPress={end} containerStyle={styles.flex} dense />
      </View>
    </View>
  );
}

/** The remaining revisit stops, revealed by dragging the sheet up. */
export function RevisitSkippedBody({ rows, onGo }: Pick<HeaderProps, "rows" | "onGo">) {
  return (
    <View style={styles.body}>
      {rows.map((row) => (
        <StopGoRow key={row.stopId} row={row} onGo={onGo} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { gap: spacing.sm },
  titleBlock: { gap: 2 },
  eyebrow: { ...typography.eyebrow, color: colors.field.pinSkipped },
  title: { ...typography.heading, color: colors.text },
  actions: { flexDirection: "row", gap: spacing.xs },
  flex: { flex: 1 },
  body: { gap: spacing.xs },
});
