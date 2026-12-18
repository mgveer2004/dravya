import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SheetModal } from "../../../components/sheet-modal";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../../theme/tokens";
import { addIstDays } from "../../../utils/ist-date";
import { buildSixtyDayWindow, EOD_WINDOW_DAYS, groupEodDaysByMonth } from "../eod-helpers";

type EodDatePickerSheetProps = {
  visible: boolean;
  selectedDate: string;
  todayIst: string;
  onSelect: (date: string) => void;
  onClose: () => void;
};

/** Today, Yesterday, then every day of the last 60 IST days grouped by month, newest first. */
export function EodDatePickerSheet({ visible, selectedDate, todayIst, onSelect, onClose }: EodDatePickerSheetProps) {
  const groups = useMemo(() => groupEodDaysByMonth(buildSixtyDayWindow(todayIst).days), [todayIst]);
  const yesterday = addIstDays(todayIst, -1);
  const pick = (date: string) => {
    onSelect(date);
    onClose();
  };

  return (
    <SheetModal visible={visible} title="Choose a day" onClose={onClose} expand>
      <View style={styles.quickRow}>
        <QuickJump label="Today" active={selectedDate === todayIst} onPress={() => pick(todayIst)} />
        <QuickJump label="Yesterday" active={selectedDate === yesterday} onPress={() => pick(yesterday)} />
      </View>
      <Text style={styles.hint} maxFontSizeMultiplier={fontScale.header}>
        Reports are kept for the last {EOD_WINDOW_DAYS} days.
      </Text>
      <ScrollView style={styles.scroll} nestedScrollEnabled showsVerticalScrollIndicator={false}>
        {groups.map((group) => (
          <View key={group.title} style={styles.group}>
            <Text style={styles.groupTitle} accessibilityRole="header">
              {group.title}
            </Text>
            {group.days.map((day) => {
              const active = day.date === selectedDate;
              return (
                <Pressable
                  key={day.date}
                  accessibilityRole="button"
                  accessibilityLabel={day.label}
                  accessibilityState={{ selected: active }}
                  onPress={() => pick(day.date)}
                  style={({ pressed }) => [styles.row, active && styles.rowActive, pressed && !active && styles.rowPressed]}
                >
                  <Text style={[styles.rowText, active && styles.rowTextActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                    {day.label}
                  </Text>
                  {active ? <Ionicons name="checkmark" size={18} color={colors.goldInk} /> : null}
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>
    </SheetModal>
  );
}

function QuickJump({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Jump to ${label}`}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.quick, active && styles.quickActive]}
    >
      <Text style={[styles.quickText, active && styles.quickTextActive]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  quickRow: { flexDirection: "row", gap: spacing.xs },
  quick: {
    flex: 1,
    minWidth: 0,
    minHeight: touchTarget.min,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.goldBadge,
    paddingHorizontal: spacing.sm,
  },
  quickActive: { backgroundColor: colors.goldHero, borderColor: colors.goldHero },
  quickText: { ...typography.bodyStrong, color: colors.goldText },
  quickTextActive: { color: colors.goldInk },
  hint: { ...typography.caption, color: colors.textMuted },
  scroll: { flexGrow: 0, flexShrink: 1 },
  group: { gap: spacing.xxs, paddingBottom: spacing.sm },
  groupTitle: { ...typography.eyebrow, color: colors.goldText, paddingVertical: spacing.xxs },
  row: {
    minHeight: touchTarget.min + 4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
  },
  rowActive: { backgroundColor: colors.goldHero },
  rowPressed: { backgroundColor: colors.surfaceTint },
  rowText: { ...typography.body, color: colors.text, flex: 1, minWidth: 0 },
  rowTextActive: { ...typography.bodyStrong, color: colors.goldInk },
});
