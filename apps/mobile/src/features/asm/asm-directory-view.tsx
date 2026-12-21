import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AmbientScreenBackdrop } from "../../components/ambient-screen-backdrop";
import { Banner } from "../../components/banner";
import { Button } from "../../components/button";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedBack } from "../../hooks/use-guarded-navigate";
import { colors, fontScale, getScreenPadding, radii, spacing, touchTarget, typography } from "../../theme/tokens";
import { scopeToArea } from "../directory/area-switcher";
import { AreaSwitcher } from "../directory/components/area-switcher";
import { CategoryChipBar } from "../directory/components/category-chip-bar";
import { DirectoryCard } from "../directory/components/directory-cards";
import { EntityTypeDropdown } from "../directory/components/entity-type-dropdown";
import { MapToggleButton } from "../directory/components/map-toggle-button";
import { TerritoryMapView } from "../directory/components/territory-map-view";
import { TierDropdown } from "../directory/components/tier-dropdown";
import { chipOptionsFor, filterEntries, resolveChip, resolveTier, TIER_FILTER_OPTIONS, type DirectoryEntry, type EntityTypeFilter, type TierFilter } from "../directory/entries";
import { selectMapEntities } from "../directory/map-filter";
import { buildMapPinsFor } from "../directory/map-pins";
import type { ProfileTarget } from "../directory/profile-route";
import { AsmAddMenuButton } from "./asm-add-menu-button";
import {
  ASM_DIRECTORY_COPY,
  asmEntityTypeCounts,
  asmEntriesFor,
  buildAsmDirectoryEntries,
  filterAsmEntries,
  partitionAsmDirectoryRecords,
  resolveAsmAreaId,
} from "./asm-directory";
import { useAsmDirectory, useAsmOpenProfile } from "./use-asm-directory";

const CONTROL_SIZE = 46;
const BOTTOM_CLEARANCE = 88;

/**
 * ASM Directory (menu drawer): Area switcher (All Areas or one), search + map toggle, entity-type and tier menus,
 * category chips, then cards or the territory map. Approved views show ACTIVE rows only; `My Pending` shows only the
 * ASM's own submissions waiting for their RBM.
 */
export function AsmDirectoryView() {
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  const openProfile = useAsmOpenProfile();
  const goBack = useGuardedBack("/(asm)/(tabs)");
  const directory = useAsmDirectory();

  const [view, setView] = useState<"list" | "map">("list");
  const [query, setQuery] = useState("");
  const [type, setType] = useState<EntityTypeFilter>("ALL");
  const [chipChoice, setChipChoice] = useState("ALL");
  const [tierChoice, setTierChoice] = useState<TierFilter>("ALL");
  const [chosenAreaId, setChosenAreaId] = useState<string | null>(null);

  const { areas, doctors, chemists, userId } = directory;
  const activeAreaId = resolveAsmAreaId(areas, chosenAreaId);
  const entries = useMemo(() => {
    const records = partitionAsmDirectoryRecords({
      doctors: scopeToArea(doctors, areas, activeAreaId),
      chemists: scopeToArea(chemists, areas, activeAreaId),
      currentUserId: userId,
    });
    return buildAsmDirectoryEntries(records);
  }, [doctors, chemists, areas, activeAreaId, userId]);

  const base = asmEntriesFor(entries, type);
  const chips = useMemo(() => chipOptionsFor(type, base), [type, base]);
  const chip = resolveChip(type, chipChoice, base);
  const tier = resolveTier(type, tierChoice);
  const filtered = useMemo(() => filterAsmEntries(entries, { type, chip, query, tier }), [entries, type, chip, query, tier]);
  const pins = useMemo(() => buildMapPinsFor(selectMapEntities(base, { type, chip, query, tier })), [base, type, chip, query, tier]);
  const counts = useMemo(() => asmEntityTypeCounts(entries), [entries]);
  const tierCounts = useMemo(() => {
    const result: Partial<Record<TierFilter, number>> = {};
    for (const option of TIER_FILTER_OPTIONS) result[option.value] = filterEntries(base, { type: "ALL", chip: "ALL", query: "", tier: option.value }).length;
    return result;
  }, [base]);

  const filtersActive = query.trim() !== "" || chip !== "ALL" || tier !== "ALL";
  const myPending = type === "MY_PENDING";

  const changeType = (next: EntityTypeFilter) => {
    setType(next);
    setChipChoice("ALL");
  };
  return (
    <AmbientScreenBackdrop>
      <SafeAreaView style={styles.flex} edges={["top", "left", "right"]}>
        <View style={[styles.top, { paddingHorizontal: gutter }]}>
          <View style={styles.titleRow}>
            <PressableScale accessibilityLabel="Back" onPress={goBack} containerStyle={styles.back} style={styles.backInner}>
              <Ionicons name="arrow-back" size={24} color={colors.text} />
            </PressableScale>
            <View style={styles.titleGroup}>
              <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
                Directory
              </Text>
              <AreaSwitcher
                areas={areas}
                activeId={activeAreaId}
                onChange={setChosenAreaId}
                allAreas={{ label: "All Areas", onSelect: () => setChosenAreaId(null) }}
              />
            </View>
            <AsmAddMenuButton />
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
              {directory.isLoading ? (
                <Centered label="Loading your territory…" loading />
              ) : (
                <TerritoryMapView pins={pins} onViewProfile={openProfile} emptyMessage={filtersActive || myPending ? "No pins match these filters." : undefined} />
              )}
            </View>
          ) : (
            <DirectoryList
              data={filtered}
              gutter={gutter}
              myPending={myPending}
              isLoading={directory.isLoading}
              isRefreshing={directory.isRefreshing}
              hasError={directory.error !== null && doctors.length + chemists.length === 0}
              hasAnyEntries={base.length > 0}
              onRefresh={() => void directory.refresh()}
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
  myPending: boolean;
  isLoading: boolean;
  isRefreshing: boolean;
  hasError: boolean;
  hasAnyEntries: boolean;
  onRefresh: () => void;
  onOpen: (target: ProfileTarget) => void;
};

function DirectoryList({ data, gutter, myPending, isLoading, isRefreshing, hasError, hasAnyEntries, onRefresh, onOpen }: ListProps) {
  const insets = useSafeAreaInsets();
  if (isLoading) return <Centered label="Loading the directory…" loading />;
  if (hasError) {
    return (
      <Centered label="We couldn't load the directory. Check your connection and try again.">
        <Button label="Try again" variant="secondary" onPress={onRefresh} containerStyle={styles.retry} />
      </Centered>
    );
  }
  const emptyLabel = hasAnyEntries ? ASM_DIRECTORY_COPY.noMatch : myPending ? ASM_DIRECTORY_COPY.emptyMyPending : ASM_DIRECTORY_COPY.emptyApproved;
  return (
    <FlatList
      data={data}
      keyExtractor={(entry) => entry.key}
      renderItem={({ item }) => <DirectoryCard entry={item} onOpen={onOpen} approvalPendingLabel={ASM_DIRECTORY_COPY.pendingApproval} />}
      ItemSeparatorComponent={Separator}
      ListHeaderComponent={myPending && data.length > 0 ? <Banner tone="info" message={ASM_DIRECTORY_COPY.myPendingBanner} /> : undefined}
      ListHeaderComponentStyle={styles.listHeader}
      contentContainerStyle={[styles.listContent, { paddingHorizontal: gutter, paddingBottom: insets.bottom + BOTTOM_CLEARANCE }]}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} tintColor={colors.goldText} colors={[colors.goldText]} />}
      ListEmptyComponent={<Centered label={emptyLabel} />}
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
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.xxs, minHeight: touchTarget.min },
  back: { marginLeft: -spacing.xs },
  backInner: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  titleGroup: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: spacing.xs },
  title: { flexShrink: 1, ...typography.display, color: colors.text },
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
  listHeader: { marginBottom: spacing.sm },
  listContent: { paddingTop: spacing.xs, flexGrow: 1 },
  separator: { height: spacing.sm },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.sm, padding: spacing.xl },
  centeredText: { ...typography.body, color: colors.textSecondary, textAlign: "center" },
  retry: { alignSelf: "stretch" },
});
