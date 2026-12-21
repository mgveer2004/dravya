import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { PageScreen } from "../../components/page-screen";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { colors, fontScale, radii, shadows, spacing, tabularNums, touchTarget, typography } from "../../theme/tokens";
import { AsmAddMrSheet } from "./asm-add-mr-sheet";
import { buildTeamRoster, filterTeamRoster, formatRosterStats, teamRosterSubtitle, type TeamRosterRow } from "./asm-team-roster";
import { useAsmHomeView } from "./use-asm-home-view";

const AVATAR_SIZE = 44;

/** My Team: every MR on the ASM's team, A to Z and searchable, from the cached ASM Home snapshot and territory (no request of its own). */
export function AsmTeamRosterView() {
  const open = useGuardedNavigate();
  const home = useAsmHomeView();
  const [query, setQuery] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const pull = useUserRefresh(() => home.refetch());

  const source = home.loaded?.data ?? null;
  const stale = home.view?.stale ?? false;
  const roster = useMemo(
    () => (source || home.territory ? buildTeamRoster(source, home.territory, { isStaleDay: stale }) : null),
    [source, home.territory, stale],
  );
  const rows = useMemo(() => (roster ? filterTeamRoster(roster.rows, query) : []), [roster, query]);
  const trimmed = query.trim();
  const openMr = (mrId: string) => open(`/(asm)/mr/${mrId}`);
  const messageMr = (mrId: string) => open(`/(asm)/messages/${mrId}`);

  return (
    <PageScreen
      title="My Team"
      subtitle={roster ? teamRosterSubtitle(roster) : undefined}
      refreshing={pull.refreshing}
      onRefresh={() => void pull.refresh()}
      headerRight={
        <PressableScale accessibilityRole="button" accessibilityLabel="Add MR" accessibilityHint="Opens the Add MR form" onPress={() => setAddOpen(true)} hitSlop={4} style={styles.add}>
          <Ionicons name="add" size={20} color={colors.goldText} />
          <Text style={styles.addText} maxFontSizeMultiplier={fontScale.header}>
            Add MR
          </Text>
        </PressableScale>
      }
    >
      {home.loaded?.fromCache || stale ? <Banner tone="info" message="Showing offline data — pull down to refresh live status." /> : null}
      {!roster ? (
        home.error ? (
          <Banner tone="warning" title="Couldn't load your team" message="Pull down to try again." />
        ) : (
          <ActivityIndicator style={styles.spinner} size="large" color={colors.goldText} />
        )
      ) : roster.mrCount === 0 ? (
        <Text style={styles.empty}>No MRs assigned to your team yet.</Text>
      ) : (
        <>
          <SearchBar value={query} onChange={setQuery} />
          {rows.length === 0 ? (
            <View style={styles.noMatch}>
              <Text style={styles.empty}>{`No MRs match "${trimmed}"`}</Text>
              <Button label="Clear search" variant="secondary" onPress={() => setQuery("")} />
            </View>
          ) : (
            <View style={styles.list}>
              {rows.map((row) => (
                <RosterCard key={row.mrId} row={row} onPress={() => openMr(row.mrId)} onMessage={() => messageMr(row.mrId)} />
              ))}
            </View>
          )}
          {home.view?.teamTruncated ? <Text style={styles.note}>Showing the first 100 MRs on your team.</Text> : null}
        </>
      )}
      <AsmAddMrSheet visible={addOpen} onClose={() => setAddOpen(false)} onCreated={() => home.refetch()} />
    </PageScreen>
  );
}

function SearchBar({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <View style={styles.search}>
      <Ionicons name="search" size={18} color={colors.textMuted} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder="Search by name, area code, or ID..."
        placeholderTextColor={colors.placeholder}
        selectionColor={colors.goldFocus}
        style={styles.searchInput}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        accessibilityLabel="Search your team"
        clearButtonMode="never"
        maxFontSizeMultiplier={fontScale.header}
      />
      {value.length > 0 ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onChange("")} hitSlop={8} style={styles.clear}>
          <Ionicons name="close-circle" size={18} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

function RosterCard({ row, onPress, onMessage }: { row: TeamRosterRow; onPress: () => void; onMessage: () => void }) {
  const stats = formatRosterStats(row.stats);
  const unassigned = row.areas.length === 0;
  return (
    <View style={styles.card}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${row.fullName}${row.employeeCode ? `, ${row.employeeCode}` : ""}. ${row.areaCodeLabel}. ${stats}.`}
        accessibilityHint={`Opens ${row.fullName}'s profile`}
        onPress={onPress}
        containerStyle={styles.main}
        style={styles.mainInner}
      >
        <View style={styles.avatar}>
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
          <Text style={styles.stats} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
            {stats}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color={colors.chevronMuted} />
      </PressableScale>
      <PressableScale accessibilityRole="button" accessibilityLabel={`Message ${row.fullName}`} onPress={onMessage} hitSlop={4} style={styles.message}>
        <Ionicons name="chatbubble-ellipses-outline" size={20} color={colors.goldText} />
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  add: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xxs,
    minHeight: touchTarget.min,
    minWidth: touchTarget.min,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  addText: { ...typography.label, fontWeight: "700", color: colors.goldText },
  spinner: { marginVertical: spacing.xl },
  empty: { ...typography.body, color: colors.textMuted, paddingVertical: spacing.sm },
  note: { ...typography.caption, color: colors.textMuted },
  noMatch: { gap: spacing.xs },
  list: { gap: spacing.xs },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: touchTarget.min,
    paddingLeft: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderWarm,
    ...shadows.card,
  },
  searchInput: { flex: 1, minWidth: 0, ...typography.body, color: colors.text, paddingVertical: spacing.xs },
  clear: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  card: {
    flexDirection: "row",
    alignItems: "center",
    paddingRight: spacing.xxs,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    ...shadows.card,
  },
  main: { flex: 1, minWidth: 0, alignSelf: "stretch" },
  mainInner: { flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: spacing.sm, paddingLeft: spacing.md, paddingRight: spacing.xxs },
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
  stats: { ...typography.caption, ...tabularNums, color: colors.textSecondary },
  message: { minWidth: touchTarget.min, minHeight: touchTarget.min, alignItems: "center", justifyContent: "center" },
});
