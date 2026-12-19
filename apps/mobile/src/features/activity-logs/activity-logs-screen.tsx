import Ionicons from "@expo/vector-icons/Ionicons";
import { useCallback } from "react";
import { FlatList, RefreshControl, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AmbientScreenBackdrop } from "../../components/ambient-screen-backdrop";
import { Banner } from "../../components/banner";
import { PressableScale } from "../../components/pressable-scale";
import { useGuardedBack } from "../../hooks/use-guarded-navigate";
import { colors, fontScale, getScreenPadding, spacing, touchTarget, typography } from "../../theme/tokens";
import type { ActivityEntity } from "./activity-logs-helpers";
import { ActivityStateCard } from "./components/activity-state-card";
import { EntityFilters } from "./components/entity-filters";
import { EntityRow } from "./components/entity-row";
import { MicroAreaChips } from "./components/micro-area-chips";
import { TerritoryHeaderCard } from "./components/territory-header-card";
import { VisitRecapSheet } from "./components/visit-recap-sheet";
import {
  LIST_FROM_CACHE,
  LIST_LOAD_FAILED,
  NO_ENTITIES_MESSAGE,
  NO_ENTITIES_TITLE,
  NO_MATCHES_MESSAGE,
  NO_MATCHES_TITLE,
  type ActivityListState,
} from "./screen-model";
import { useActivityLogs } from "./use-activity-logs";
import { useVisitRecaps } from "./use-visit-recaps";

/** Keeps the last row clear of the floating tab bar. */
const BOTTOM_CLEARANCE = 96;

/** MR Activity Logs: Area header, Micro-Area chips, type filter + search, and each doctor / chemist's last 8 visits. */
export function ActivityLogsScreen() {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const gutter = getScreenPadding(width);
  const goBack = useGuardedBack("/(mr)");
  const logs = useActivityLogs();
  const recaps = useVisitRecaps();
  const { open } = recaps;

  const openEntity = useCallback(
    (entity: ActivityEntity) => open({ kind: entity.kind, id: entity.id, name: entity.name, microAreaName: entity.microAreaName }),
    [open],
  );

  const listHeader = (
    <View style={styles.header}>
      <TerritoryHeaderCard header={logs.header} />
      {logs.fromCache ? <Banner tone="info" message={LIST_FROM_CACHE} /> : null}
      {logs.listState === "list" || logs.listState === "no-matches" ? (
        <>
          <EntityFilters kind={logs.kind} counts={logs.kindCounts} onKind={logs.setKind} query={logs.query} onQuery={logs.setQuery} />
          <MicroAreaChips chips={logs.chips} active={logs.microArea} onChange={logs.setMicroArea} />
        </>
      ) : null}
    </View>
  );

  return (
    <AmbientScreenBackdrop>
      <SafeAreaView style={styles.flex} edges={["top", "left", "right"]}>
        <View style={[styles.titleRow, { paddingHorizontal: gutter }]}>
          <PressableScale accessibilityLabel="Back" onPress={goBack} containerStyle={styles.back} style={styles.backInner}>
            <Ionicons name="arrow-back" size={24} color={colors.text} />
          </PressableScale>
          <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={fontScale.header} accessibilityRole="header">
            Activity Logs
          </Text>
        </View>
        <FlatList
          data={logs.listState === "list" ? logs.visible : []}
          keyExtractor={(entity) => entity.key}
          renderItem={({ item }) => <EntityRow entity={item} onOpen={openEntity} />}
          ItemSeparatorComponent={Separator}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={<ListState state={logs.listState} onRetry={logs.refresh} onReset={logs.resetFilters} />}
          contentContainerStyle={[styles.content, { paddingHorizontal: gutter, paddingBottom: insets.bottom + BOTTOM_CLEARANCE }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl refreshing={logs.refreshing} onRefresh={logs.refresh} tintColor={colors.goldText} colors={[colors.goldText]} />}
          initialNumToRender={12}
          windowSize={7}
        />
      </SafeAreaView>
      <VisitRecapSheet state={recaps.state} onClose={recaps.close} onRetry={recaps.retry} onOlder={recaps.older} onNewer={recaps.newer} />
    </AmbientScreenBackdrop>
  );
}

function ListState({ state, onRetry, onReset }: { state: ActivityListState; onRetry: () => void; onReset: () => void }) {
  switch (state) {
    case "loading":
      return <ActivityStateCard kind="loading" message="Loading your doctors and chemists…" />;
    case "error":
      return <ActivityStateCard kind="error" message={LIST_LOAD_FAILED} onRetry={onRetry} />;
    case "empty":
      return <ActivityStateCard kind="empty" title={NO_ENTITIES_TITLE} message={NO_ENTITIES_MESSAGE} />;
    case "no-matches":
      return <ActivityStateCard kind="empty" title={NO_MATCHES_TITLE} message={NO_MATCHES_MESSAGE} actionLabel="Reset Filters" onAction={onReset} />;
    case "list":
      return null;
  }
}

const Separator = () => <View style={styles.separator} />;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.xxs, minHeight: touchTarget.min, paddingTop: spacing.xs },
  back: { marginLeft: -spacing.xs },
  backInner: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center" },
  title: { ...typography.display, color: colors.text, flex: 1, minWidth: 0 },
  content: { paddingTop: spacing.sm, flexGrow: 1 },
  header: { gap: spacing.sm, paddingBottom: spacing.sm },
  separator: { height: spacing.xs },
});
