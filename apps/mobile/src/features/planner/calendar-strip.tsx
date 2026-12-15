import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, fontScale, radii, spacing, tabularNums, typography } from "../../theme/tokens";
import { showsTodayJump, type CalendarCell, type CalendarModel } from "./calendar";

type CalendarStripProps = {
  calendar: CalendarModel;
  onSelect: (date: string) => void;
  onStep: (direction: -1 | 1) => void;
  onJumpToToday: () => void;
};

/** Week strip or month grid. A gold dot marks a personal reminder. Past days are dimmed and still tappable. */
export function CalendarStrip({ calendar, onSelect, onStep, onJumpToToday }: CalendarStripProps) {
  const jump = showsTodayJump(calendar);
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Pressable accessibilityLabel="Previous" onPress={() => onStep(-1)} style={styles.arrow} hitSlop={8}>
          <Ionicons name="chevron-back" size={20} color={colors.goldText} />
        </Pressable>
        <Text style={styles.label} accessibilityRole="header" maxFontSizeMultiplier={fontScale.header}>
          {calendar.label}
        </Text>
        <Pressable accessibilityLabel="Next" onPress={() => onStep(1)} style={styles.arrow} hitSlop={8}>
          <Ionicons name="chevron-forward" size={20} color={colors.goldText} />
        </Pressable>
      </View>
      {jump ? (
        <Pressable accessibilityLabel="Jump to today" onPress={onJumpToToday} style={styles.todayPill}>
          <Text style={styles.todayText}>Today</Text>
        </Pressable>
      ) : null}
      {calendar.mode === "month" ? (
        <View style={styles.weekdays}>
          {calendar.weekdayHeaders.map((weekday) => (
            <Text key={weekday} style={styles.weekday}>
              {weekday}
            </Text>
          ))}
        </View>
      ) : null}
      <View style={styles.grid}>
        {calendar.cells.map((cell) => (
          <DayCell key={cell.date} cell={cell} showWeekday={calendar.mode === "week"} onSelect={onSelect} />
        ))}
      </View>
    </View>
  );
}

function DayCell({ cell, showWeekday, onSelect }: { cell: CalendarCell; showWeekday: boolean; onSelect: (date: string) => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={cell.date}
      accessibilityState={{ selected: cell.selected }}
      onPress={() => onSelect(cell.date)}
      style={[styles.cell, cell.isPast && !cell.selected && styles.cellPast, cell.selected && styles.cellSelected, !cell.selected && cell.isToday && styles.cellToday]}
    >
      {showWeekday ? <Text style={[styles.weekday, cell.selected && styles.onGold]}>{cell.weekdayShort}</Text> : null}
      <Text style={[styles.day, !cell.inMonth && styles.dayMuted, cell.selected && styles.onGold]}>{cell.day}</Text>
      <View style={styles.dots}>{cell.hasReminder ? <View style={[styles.dot, cell.selected && styles.dotOnGold]} /> : null}</View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    padding: spacing.sm,
    gap: spacing.xs,
  },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  arrow: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  label: { ...typography.heading, color: colors.text },
  todayPill: {
    alignSelf: "center",
    minHeight: 28,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    justifyContent: "center",
  },
  todayText: { ...typography.label, color: colors.goldText },
  weekdays: { flexDirection: "row" },
  weekday: { ...typography.micro, color: colors.textMuted, flex: 1, textAlign: "center" },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  cell: {
    width: `${100 / 7}%`,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.md,
    gap: 2,
    paddingVertical: spacing.xxs,
  },
  cellPast: { opacity: 0.4 },
  cellSelected: { backgroundColor: colors.goldHero },
  cellToday: { borderWidth: 1, borderColor: colors.goldBorder },
  day: { ...typography.bodyStrong, ...tabularNums, color: colors.text },
  dayMuted: { color: colors.textMuted },
  onGold: { color: colors.goldInk },
  dots: { height: 6, alignItems: "center", justifyContent: "center" },
  dot: { width: 5, height: 5, borderRadius: radii.pill, backgroundColor: colors.gold },
  dotOnGold: { backgroundColor: colors.goldInk },
});
