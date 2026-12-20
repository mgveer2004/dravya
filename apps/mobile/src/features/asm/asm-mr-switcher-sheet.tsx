import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SheetModal } from "../../components/sheet-modal";
import { colors, fontScale, radii, spacing, tabularNums, touchTarget, typography } from "../../theme/tokens";
import { filterTeamRoster, type TeamRosterRow } from "./asm-team-roster";

const AVATAR_SIZE = 40;

type AsmMrSwitcherSheetProps = {
  visible: boolean;
  /** The cached My Team roster (no request of its own). */
  rows: readonly TeamRosterRow[];
  activeMrId: string;
  onSelect: (mrId: string) => void;
  onClose: () => void;
};

/** Switch MR in place: the EOD screen keeps its selected day and swaps the MR, so Back never walks a trail of MRs. */
export function AsmMrSwitcherSheet({ visible, rows, activeMrId, onSelect, onClose }: AsmMrSwitcherSheetProps) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => filterTeamRoster(rows, query), [rows, query]);
  const close = () => {
    setQuery("");
    onClose();
  };
  const pick = (mrId: string) => {
    onSelect(mrId);
    close();
  };

  return (
    <SheetModal visible={visible} title="Switch MR" onClose={close} expand>
      <Text style={styles.subtitle} maxFontSizeMultiplier={fontScale.header}>
        {`${rows.length} MR${rows.length === 1 ? "" : "s"} on your team`}
      </Text>
      {rows.length > 1 ? (
        <View style={styles.search}>
          <Ionicons name="search" size={18} color={colors.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search by name, area code, or ID..."
            placeholderTextColor={colors.placeholder}
            selectionColor={colors.goldFocus}
            style={styles.searchInput}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            accessibilityLabel="Search your team"
            maxFontSizeMultiplier={fontScale.header}
          />
          {query.length > 0 ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setQuery("")} hitSlop={8} style={styles.clear}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled" nestedScrollEnabled showsVerticalScrollIndicator={false}>
        {shown.length === 0 ? <Text style={styles.empty}>{`No MRs match "${query.trim()}"`}</Text> : null}
        {shown.map((row) => (
          <MrRow key={row.mrId} row={row} active={row.mrId === activeMrId} onPress={() => pick(row.mrId)} />
        ))}
      </ScrollView>
    </SheetModal>
  );
}

function MrRow({ row, active, onPress }: { row: TeamRosterRow; active: boolean; onPress: () => void }) {
  const unassigned = row.areas.length === 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${row.fullName}${row.employeeCode ? `, ${row.employeeCode}` : ""}. ${row.areaCodeLabel}.`}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, active && styles.rowActive, pressed && !active && styles.rowPressed]}
    >
      <View style={[styles.avatar, active && styles.avatarActive]}>
        <Text style={styles.initials} maxFontSizeMultiplier={fontScale.header}>
          {row.initials}
        </Text>
      </View>
      <View style={styles.identity}>
        <View style={styles.nameRow}>
          <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {row.fullName}
          </Text>
          {row.employeeCode ? (
            <Text style={styles.code} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {row.employeeCode}
            </Text>
          ) : null}
        </View>
        <View style={[styles.areaPill, unassigned && styles.areaPillMuted]}>
          <Text style={[styles.areaText, unassigned && styles.areaTextMuted]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {row.areaCodeLabel}
          </Text>
        </View>
      </View>
      {active ? (
        <View style={styles.check}>
          <Ionicons name="checkmark" size={16} color={colors.goldInk} />
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  subtitle: { ...typography.caption, ...tabularNums, color: colors.textSecondary, marginTop: -spacing.xs },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: touchTarget.min,
    paddingLeft: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceInput,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  searchInput: { flex: 1, minWidth: 0, ...typography.body, color: colors.text, paddingVertical: spacing.xs },
  clear: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  scroll: { flexGrow: 0, flexShrink: 1 },
  empty: { ...typography.body, color: colors.textMuted, paddingVertical: spacing.sm },
  row: {
    minHeight: touchTarget.min + spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.surface,
    marginBottom: spacing.xxs,
  },
  rowActive: { backgroundColor: colors.surfaceTint, borderColor: colors.goldBorder },
  rowPressed: { backgroundColor: colors.sectionSheet },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  avatarActive: { borderColor: colors.goldRing },
  initials: { ...typography.bodyStrong, color: colors.goldText },
  identity: { flex: 1, minWidth: 0, gap: spacing.xxs },
  nameRow: { flexDirection: "row", alignItems: "baseline", gap: spacing.xs },
  name: { ...typography.bodyStrong, color: colors.text, flexShrink: 1 },
  code: { ...typography.caption, ...tabularNums, color: colors.textMuted },
  areaPill: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.sectionSheet,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  areaPillMuted: { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
  areaText: { ...typography.micro, ...tabularNums, color: colors.textSecondary },
  areaTextMuted: { color: colors.textMuted },
  check: {
    width: 28,
    height: 28,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldHero,
  },
});
