import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SheetModal } from "../../../components/sheet-modal";
import { colors, fontScale, radii, spacing, typography } from "../../../theme/tokens";
import { AD_HOC_FILTERS, adHocActionMode, adHocAddedCopy, adHocErrorFeedback, buildAdHocCandidates, type AdHocCandidate, type AdHocFeedback, type AdHocFilter } from "../ad-hoc-picker";
import type { AdHocStopAdded } from "../runtime";
import type { AdHocSubject, LatLng, TrackerState } from "../types";
import { useAdHocDirectory } from "../use-ad-hoc-directory";
import { TRACKER_COPY } from "../view-models";
import { AdHocCandidateRow } from "./ad-hoc-candidate-row";

type Props = {
  state: TrackerState;
  /** The MR's last fix (nearest first). */
  from: LatLng | null;
  /** trackerRuntime.addAdHocStop. */
  onAdd: (subject: AdHocSubject, areaIds: readonly string[], activateNow: boolean) => Promise<AdHocStopAdded>;
  /** The stop was added; the sheet is closing with this toast. */
  onAdded: (message: string) => void;
  /** GO on a stop diverted earlier (ALREADY_ON_ROUTE_DIVERTED); reports its own failure. */
  onRevisit: (stopId: string, label: string) => unknown;
  onClose: () => void;
};

/** `+ Add Stop`: search the MR's cached, approved, active doctors and chemists in their assigned Areas and add one to today's route. */
export function AdHocStopSheet({ state, from, onAdd, onAdded, onRevisit, onClose }: Props) {
  const directory = useAdHocDirectory();
  // Distances are taken from where the MR opened the sheet, so new GPS fixes never reshuffle rows under a finger.
  const [origin] = useState(from);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AdHocFilter>("ALL");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ key: string; value: AdHocFeedback } | null>(null);
  const mode = adHocActionMode(state);

  const candidates = useMemo(
    () => buildAdHocCandidates({ doctors: directory.doctors, chemists: directory.chemists, areaIds: directory.areaIds, query, filter, from: origin }),
    [directory.doctors, directory.chemists, directory.areaIds, query, filter, origin],
  );

  const add = async (candidate: AdHocCandidate) => {
    setBusyKey(candidate.key);
    setFeedback(null);
    try {
      const result = await onAdd(candidate.subject, directory.areaIds, mode.activateNow);
      onAdded(adHocAddedCopy(candidate.name, result.armed));
    } catch (err) {
      setFeedback({ key: candidate.key, value: adHocErrorFeedback(err, candidate.name, state) });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <SheetModal visible title="Add Stop" onClose={busyKey ? () => undefined : onClose}>
      <Text style={styles.helper}>{TRACKER_COPY.adHocHelper}</Text>
      <View style={styles.search}>
        <Ionicons name="search-outline" size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search name, clinic or Micro-Area"
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.field.primary}
          autoCorrect={false}
          returnKeyType="search"
          accessibilityLabel="Search doctors and chemists"
          style={styles.searchInput}
        />
      </View>
      <View style={styles.filters} accessibilityRole="radiogroup" accessibilityLabel="Show">
        {AD_HOC_FILTERS.map((option) => {
          const selected = option.value === filter;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              hitSlop={4}
              onPress={() => setFilter(option.value)}
              style={[styles.chip, selected && styles.chipSelected]}
            >
              <Text style={[styles.chipLabel, selected && styles.chipLabelSelected]} maxFontSizeMultiplier={fontScale.header}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {directory.isLoading && candidates.length === 0 ? (
        <ActivityIndicator style={styles.loading} color={colors.field.primary} />
      ) : (
        <FlatList
          data={candidates}
          keyExtractor={(item) => item.key}
          style={styles.list}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          initialNumToRender={12}
          ListEmptyComponent={<Text style={styles.empty}>{emptyCopy(directory.areaIds.length, query)}</Text>}
          renderItem={({ item }) => (
            <AdHocCandidateRow
              candidate={item}
              mode={mode}
              busy={busyKey === item.key}
              locked={busyKey !== null && busyKey !== item.key}
              feedback={feedback?.key === item.key ? feedback.value : null}
              onAdd={add}
              onRevisit={onRevisit}
            />
          )}
        />
      )}
    </SheetModal>
  );
}

function emptyCopy(areaCount: number, query: string): string {
  if (areaCount === 0) return "Your assigned Areas aren't on this phone yet. Open Home once while online.";
  return query.trim() === "" ? "No approved active doctors or chemists in your Areas yet." : "No match in your Areas.";
}

const styles = StyleSheet.create({
  helper: { ...typography.caption, color: colors.textSecondary, marginTop: -spacing.xxs },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    height: 46,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  searchInput: { flex: 1, ...typography.body, color: colors.text, paddingVertical: 0 },
  filters: { flexDirection: "row", gap: spacing.xs },
  chip: {
    height: 36,
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  chipSelected: { backgroundColor: colors.field.primaryTint, borderColor: colors.field.primaryTintBorder },
  chipLabel: { ...typography.label, color: colors.textSecondary },
  chipLabelSelected: { color: colors.field.primary },
  loading: { paddingVertical: spacing.xl },
  list: { flexShrink: 1, minHeight: 220 },
  empty: { ...typography.body, color: colors.textSecondary, paddingVertical: spacing.lg, textAlign: "center" },
});
