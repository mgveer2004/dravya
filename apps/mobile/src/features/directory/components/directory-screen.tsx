import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AmbientScreenBackdrop } from "../../../components/ambient-screen-backdrop";
import { Button } from "../../../components/button";
import { PressableScale } from "../../../components/pressable-scale";
import { useTerritory } from "../../../home/use-home-data";
import { colors, fontScale, getScreenPadding, radii, spacing, typography } from "../../../theme/tokens";
import { resolveActiveAreaId, scopeToArea, type AreaOption } from "../area-switcher";
import {
  buildDirectoryEntries,
  chipOptionsFor,
  ENTITY_TYPE_FILTERS,
  filterEntries,
  resolveChip,
  resolveTier,
  TIER_FILTER_OPTIONS,
  type DirectoryEntry,
  type EntityTypeFilter,
  type TierFilter,
} from "../entries";
import { selectMapEntities } from "../map-filter";
import { buildMapPinsFor } from "../map-pins";
import { areasFromTerritories } from "../territory-picker";
import { useDirectoryData } from "../use-directory-data";
import { useOpenProfile, type ProfileTarget } from "../use-open-profile";
import { AddMenuButton } from "./add-menu-button";
import { AreaSwitcher } from "./area-switcher";
import { CategoryChipBar } from "./category-chip-bar";
import { DirectoryCard } from "./directory-cards";
import { EntityTypeDropdown } from "./entity-type-dropdown";
import { MapToggleButton } from "./map-toggle-button";
import { TerritoryMapView } from "./territory-map-view";
import { TierDropdown } from "./tier-dropdown";

const CONTROL_SIZE = 46;
/** Keeps the last card clear of the floating tab bar (design system: bottom inset + 88). */
const BOTTOM_CLEARANCE = 88;

/** MR Directory tab: header + Area switcher, search + map toggle, entity-type dropdown, category chips, cards or territory map. */
export function DirectoryScreen() {
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  const openProfile = useOpenProfile();
  const { doctors, chemists, isLoading, isRefreshing, error, refresh } = useDirectoryData();
  const { loaded: territory } = useTerritory();

  const [view, setView] = useState<"list" | "map">("list");
  const [query, setQuery] = useState("");
  const [type, setType] = useState<EntityTypeFilter>("ALL");
  const [chipChoice, setChipChoice] = useState("ALL");
  const [tierChoice, setTierChoice] = useState<TierFilter>("ALL");
  const [chosenAreaId, setChosenAreaId] = useState<string | null>(null);

  // Area scope: the Directory list and the Territory Map only ever show the active Area.
  const areas = useMemo<AreaOption[]>(
    () => areasFromTerritories(territory?.data ?? null).map((area) => ({ id: area.id, code: area.code, name: area.name })),
    [territory],
  );
  const activeAreaId = resolveActiveAreaId(areas, chosenAreaId);
  const entries = useMemo(
    () => buildDirectoryEntries(scopeToArea(doctors, areas, activeAreaId), scopeToArea(chemists, areas, activeAreaId)),
    [doctors, chemists, areas, activeAreaId],
  );

  const chips = useMemo(() => chipOptionsFor(type, entries), [type, entries]);
  const chip = resolveChip(type, chipChoice, entries);
  const tier = resolveTier(type, tierChoice);
  const filtered = useMemo(() => filterEntries(entries, { type, chip, query, tier }), [entries, type, chip, query, tier]);
  const pins = useMemo(() => buildMapPinsFor(selectMapEntities(entries, { type, chip, query, tier })), [entries, type, chip, query, tier]);
  const counts = useMemo(() => {
    const result: Partial<Record<EntityTypeFilter, number>> = {};
    for (const option of ENTITY_TYPE_FILTERS) result[option] = filterEntries(entries, { type: option, chip: "ALL", query: "" }).length;
    return result;
  }, [entries]);
  const tierCounts = useMemo(() => {
    const result: Partial<Record<TierFilter, number>> = {};
    for (const option of TIER_FILTER_OPTIONS) result[option.value] = filterEntries(entries, { type: "ALL", chip: "ALL", query: "", tier: option.value }).length;
    return result;
  }, [entries]);

  const filtersActive = query.trim() !== "" || type !== "ALL" || chip !== "ALL" || tier !== "ALL";

  const changeType = (next: EntityTypeFilter) => {
    setType(next);
    setChipChoice("ALL");
  };

  return (
    <AmbientScreenBackdrop>
      <SafeAreaView style={styles.flex} edges={["top", "left", "right"]}>
        <View style={[styles.top, { paddingHorizontal: gutter }]}>
          <View style={styles.titleRow}>
            <View style={styles.titleGroup}>
              <Text style={styles.title} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
                Directory
              </Text>
              <AreaSwitcher areas={areas} activeId={activeAreaId} onChange={setChosenAreaId} />
            </View>
            <AddMenuButton />
          </View>

          <View style={styles.searchRow}>
            <View style={styles.search}>
              <Ionicons name="search-outline" size={18} color={colors.textMuted} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Search doctor, chemist, specialty, area"
                placeholderTextColor={colors.placeholder}
                selectionColor={colors.goldFocus}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="search"
                accessibilityLabel="Search the directory"
                style={styles.searchInput}
              />
              {query !== "" ? (
                <PressableScale accessibilityLabel="Clear search" onPress={() => setQuery("")} hitSlop={8}>
                  <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                </PressableScale>
              ) : null}
            </View>
            <MapToggleButton view={view} onToggle={() => setView((current) => (current === "list" ? "map" : "list"))} />
          </View>

          <View style={styles.filterRow}>
            <EntityTypeDropdown value={type} onChange={changeType} counts={counts} />
            {type !== "INDEPENDENT_CHEMISTS" ? <TierDropdown value={tier} onChange={setTierChoice} counts={tierCounts} /> : null}
          </View>
          <CategoryChipBar chips={chips} active={chip} onChange={setChipChoice} />
        </View>

        <View style={styles.body}>
          {view === "map" ? (
            <View style={[styles.mapWrap, { marginHorizontal: gutter }]}>
              {isLoading ? (
                <Centered label="Loading your territory…" loading />
              ) : (
                <TerritoryMapView pins={pins} onViewProfile={openProfile} emptyMessage={filtersActive ? "No pins match these filters." : undefined} />
              )}
            </View>
          ) : (
            <DirectoryList
              data={filtered}
              gutter={gutter}
              isLoading={isLoading}
              isRefreshing={isRefreshing}
              hasError={error !== null && doctors.length + chemists.length === 0}
              hasAnyEntries={entries.length > 0}
              onRefresh={() => void refresh()}
              onOpen={openProfile}
            />
          )}
        </View>
      </SafeAreaView>
    </AmbientScreenBackdrop>
  );
}

type ListProps = {
  data: DirectoryEntry[];
  gutter: number;
  isLoading: boolean;
  isRefreshing: boolean;
  hasError: boolean;
  hasAnyEntries: boolean;
  onRefresh: () => void;
  onOpen: (target: ProfileTarget) => void;
};

function DirectoryList({ data, gutter, isLoading, isRefreshing, hasError, hasAnyEntries, onRefresh, onOpen }: ListProps) {
  const insets = useSafeAreaInsets();
  if (isLoading) return <Centered label="Loading your directory…" loading />;
  if (hasError) {
    return (
      <Centered label="We couldn't load your directory. Check your connection and try again.">
        <Button label="Try again" variant="secondary" onPress={onRefresh} containerStyle={styles.retry} />
      </Centered>
    );
  }
  return (
    <FlatList
      data={data}
      keyExtractor={(entry) => entry.key}
      renderItem={({ item }) => <DirectoryCard entry={item} onOpen={onOpen} />}
      ItemSeparatorComponent={Separator}
      contentContainerStyle={[styles.listContent, { paddingHorizontal: gutter, paddingBottom: insets.bottom + BOTTOM_CLEARANCE }]}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} tintColor={colors.goldText} colors={[colors.goldText]} />}
      ListEmptyComponent={
        <Centered
          label={hasAnyEntries ? "Nothing matches these filters. Try clearing the search or choosing All." : "No doctors or chemists in your Areas yet. Tap Add to create the first one."}
        />
      }
      initialNumToRender={8}
      windowSize={7}
    />
  );
}

const Separator = () => <View style={styles.separator} />;

function Centered({ label, loading = false, children }: { label: string; loading?: boolean; children?: ReactNode }) {
  return (
    <View style={styles.centered}>
      {loading ? <ActivityIndicator color={colors.goldText} /> : null}
      <Text style={styles.centeredText}>{label}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  top: { gap: spacing.sm, paddingTop: spacing.xs, paddingBottom: spacing.xs },
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44 },
  titleGroup: { flexDirection: "row", alignItems: "center", gap: spacing.xs, flexShrink: 1 },
  title: { ...typography.display, color: colors.text },
  searchRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  filterRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  search: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    height: CONTROL_SIZE,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  searchInput: { flex: 1, height: "100%", padding: 0, ...typography.body, color: colors.text },
  body: { flex: 1 },
  mapWrap: { flex: 1, marginBottom: spacing.sm },
  listContent: { paddingTop: spacing.xs, flexGrow: 1 },
  separator: { height: spacing.sm },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.sm, padding: spacing.xl },
  centeredText: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  retry: { alignSelf: "stretch" },
});
