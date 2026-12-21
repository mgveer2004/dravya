import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { Badge } from "../../components/home-ui";
import { PageScreen } from "../../components/page-screen";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { colors, fontScale, radii, shadows, spacing, tabularNums, touchTarget, typography } from "../../theme/tokens";
import { AsmAreaManageSheet } from "./asm-area-manage-sheet";
import type { AsmZoneArea } from "./asm-areas";
import { FilterPills } from "./asm-filter-pills";
import { buildTeamRoster, initialsOf } from "./asm-team-roster";
import { filterTerritoryGroups, isAreaOccupied, TERRITORY_FILTERS, territoryCounts, type TerritoryStatusFilter } from "./asm-territories";
import { useAsmHomeView } from "./use-asm-home-view";

/** Territory & Handovers: every Area in the ASM's zones with its MR, plus Assign / Swap / Unassign per Area. */
export function AsmTerritoriesView() {
  const open = useGuardedNavigate();
  const home = useAsmHomeView();
  const pull = useUserRefresh(() => home.refetch());
  const [filter, setFilter] = useState<TerritoryStatusFilter>("ALL");
  const [query, setQuery] = useState("");
  const [managing, setManaging] = useState<AsmZoneArea | null>(null);

  const zone = home.zone;
  const source = home.loaded?.data ?? null;
  const stale = home.view?.stale ?? false;
  const counts = useMemo(() => territoryCounts(zone?.groups ?? []), [zone]);
  const groups = useMemo(() => filterTerritoryGroups(zone?.groups ?? [], filter, query), [zone, filter, query]);
  const roster = useMemo(() => buildTeamRoster(source, home.territory, { isStaleDay: stale }).rows, [source, home.territory, stale]);
  const multiZone = (zone?.groups.length ?? 0) > 1;
  const narrowing = filter !== "ALL" || query.trim().length > 0;

  return (
    <PageScreen
      title="Territory & Handovers"
      subtitle={zone ? zone.pillLabel : undefined}
      showBack
      backFallback="/(asm)/(tabs)"
      refreshing={pull.refreshing}
      onRefresh={() => void pull.refresh()}
    >
      {!zone ? (
        home.error ? (
          <Banner tone="warning" title="Couldn't load your territory" message="Pull down to try again." />
        ) : (
          <ActivityIndicator style={styles.spinner} size="large" color={colors.goldText} />
        )
      ) : (
        <>
          <SummaryStrip total={counts.total} occupied={counts.occupied} vacant={counts.vacant} />
          {zone.groups.length === 0 ? (
            <Banner tone="info" title="No zone assigned yet" message="Your RBM assigns zones and areas. Pull down to refresh once they do." />
          ) : (
            <>
              <SearchBar value={query} onChange={setQuery} />
              <FilterPills value={filter} options={TERRITORY_FILTERS} onChange={setFilter} />
              {groups.length === 0 ? (
                <View style={styles.noMatch}>
                  <Text style={styles.empty}>{query.trim() ? `No areas match "${query.trim()}"` : "No areas in this view."}</Text>
                  {narrowing ? (
                    <Button
                      label="Clear filters"
                      variant="secondary"
                      onPress={() => {
                        setQuery("");
                        setFilter("ALL");
                      }}
                    />
                  ) : null}
                </View>
              ) : (
                groups.map((group) => (
                  <View key={group.zoneId} style={styles.group}>
                    {multiZone || group.regionName ? (
                      <Text style={styles.section} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                        {group.regionName ? `${group.zoneLabel} · ${group.regionName}` : group.zoneLabel}
                      </Text>
                    ) : null}
                    {group.areas.length === 0 ? <Text style={styles.empty}>No areas in this zone yet.</Text> : null}
                    {group.areas.map((area) => (
                      <AreaCard key={area.id} area={area} onManage={() => setManaging(area)} />
                    ))}
                  </View>
                ))
              )}
            </>
          )}
        </>
      )}
      <AsmAreaManageSheet
        area={managing}
        roster={roster}
        onClose={() => setManaging(null)}
        onViewProfile={(mrId) => open(`/(asm)/mr/${mrId}`)}
        onChanged={() => home.refetch()}
      />
    </PageScreen>
  );
}

function SummaryStrip({ total, occupied, vacant }: { total: number; occupied: number; vacant: number }) {
  return (
    <View style={styles.strip} accessible accessibilityLabel={`${total} areas: ${occupied} occupied, ${vacant} vacant`}>
      <Stat label="Total Areas" value={total} />
      <View style={styles.stripDivider} />
      <Stat label="Occupied" value={occupied} />
      <View style={styles.stripDivider} />
      <Stat label="Vacant" value={vacant} highlight={vacant > 0} />
    </View>
  );
}

function Stat({ label, value, highlight = false }: { label: string; value: number; highlight?: boolean }) {
  return (
    <View style={styles.stat}>
      <Text style={[styles.statValue, highlight && styles.statValueHighlight]} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={fontScale.kpi}>
        {value}
      </Text>
      <Text style={styles.statLabel} numberOfLines={1} maxFontSizeMultiplier={fontScale.kpi}>
        {label}
      </Text>
    </View>
  );
}

function SearchBar({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <View style={styles.search}>
      <Ionicons name="search" size={18} color={colors.textMuted} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder="Search area code, name, or MR..."
        placeholderTextColor={colors.placeholder}
        selectionColor={colors.goldFocus}
        style={styles.searchInput}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        accessibilityLabel="Search areas"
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

function AreaCard({ area, onManage }: { area: AsmZoneArea; onManage: () => void }) {
  const occupied = isAreaOccupied(area);
  const code = area.code ?? area.name;
  const mrName = area.mrName ?? "Assigned MR";
  return (
    <View style={styles.card}>
      <View
        style={styles.cardBody}
        accessible
        accessibilityLabel={`${code}${area.code ? `, ${area.name}` : ""}. ${occupied ? `MR ${mrName}` : "Vacant, no MR assigned"}`}
      >
        <View style={styles.titleRow}>
          <View style={styles.codeChip}>
            <Text style={styles.codeText} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {code}
            </Text>
          </View>
          {area.code ? (
            <Text style={styles.areaName} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {area.name}
            </Text>
          ) : null}
        </View>
        {occupied ? (
          <View style={styles.occupant}>
            <View style={styles.monogram}>
              <Text style={styles.monogramText} maxFontSizeMultiplier={fontScale.header}>
                {initialsOf(mrName)}
              </Text>
            </View>
            <Text style={styles.mrName} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
              {mrName}
            </Text>
          </View>
        ) : (
          <View style={styles.vacant}>
            <Badge label="Vacant" tone="warning" icon="alert-circle-outline" />
          </View>
        )}
      </View>
      <PressableScale accessibilityRole="button" accessibilityLabel={`Manage ${code}`} onPress={onManage} hitSlop={4} style={styles.manage}>
        <Ionicons name="ellipsis-horizontal" size={20} color={colors.text} />
      </PressableScale>
    </View>
  );
}

const MONOGRAM_SIZE = 28;

const styles = StyleSheet.create({
  spinner: { marginVertical: spacing.xl },
  strip: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.espresso,
    borderWidth: 1,
    borderColor: colors.espressoBorder,
    ...shadows.elevated,
  },
  stripDivider: { width: 1, alignSelf: "stretch", backgroundColor: colors.espressoDivider },
  stat: { flex: 1, minWidth: 0, alignItems: "center", gap: 2 },
  statValue: { ...typography.kpi, color: colors.onEspresso },
  statValueHighlight: { color: colors.espressoGold },
  statLabel: { ...typography.micro, color: colors.onEspressoMuted },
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
  noMatch: { gap: spacing.xs },
  empty: { ...typography.body, color: colors.textMuted, paddingVertical: spacing.xs },
  group: { gap: spacing.xs },
  section: { ...typography.eyebrow, color: colors.goldText, paddingTop: spacing.xxs },
  card: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: spacing.md,
    paddingRight: spacing.xxs,
    paddingVertical: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderCardWarm,
    ...shadows.card,
  },
  cardBody: { flex: 1, minWidth: 0, gap: spacing.xs },
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  codeChip: {
    flexShrink: 0,
    maxWidth: "60%",
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.sectionSheet,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  codeText: { ...typography.label, ...tabularNums, color: colors.textSecondary },
  areaName: { ...typography.bodyStrong, color: colors.text, flexShrink: 1 },
  occupant: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  monogram: {
    width: MONOGRAM_SIZE,
    height: MONOGRAM_SIZE,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  monogramText: { ...typography.micro, color: colors.goldText },
  mrName: { ...typography.body, color: colors.textSecondary, flexShrink: 1 },
  vacant: { flexDirection: "row" },
  manage: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
});
