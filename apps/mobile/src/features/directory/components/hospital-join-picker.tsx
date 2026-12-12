import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SegmentedControl } from "../../../components/segmented-control";
import { colors, radii, sizes, spacing, touchTarget, typography } from "../../../theme/tokens";
import { filterHospitals, type GateMode, type JoinedHospital } from "../add-entity";

const GATE_MODES = [
  { value: "NEW", label: "New Hospital", sublabel: "Main Gate pin" },
  { value: "JOIN", label: "Join Existing", sublabel: "Share its pin" },
] as const;

type Props = {
  microAreaId: string | null;
  hospitals: readonly JoinedHospital[];
  isLoading: boolean;
  gateMode: GateMode;
  joined: JoinedHospital | null;
  onModeChange: (mode: GateMode) => void;
  onJoin: (hospital: JoinedHospital) => void;
  error?: string | null;
};

const doctorsLabel = (count: number) => `${count} doctor${count === 1 ? "" : "s"} · shared pin`;

/**
 * Rule 3A (Main Gate only): capture a brand-new hospital gate pin, or join an ACTIVE Main Gate hospital of the chosen
 * Micro-Area and reuse its shared pin (no fresh GPS capture needed).
 */
export function HospitalJoinPicker({ microAreaId, hospitals, isLoading, gateMode, joined, onModeChange, onJoin, error }: Props) {
  const [query, setQuery] = useState("");
  const [changing, setChanging] = useState(false);
  const visible = useMemo(() => filterHospitals(hospitals, query), [hospitals, query]);
  const showList = gateMode === "JOIN" && (joined === null || changing);

  return (
    <View style={styles.group}>
      <SegmentedControl label="Hospital" options={GATE_MODES} value={gateMode} onChange={onModeChange} />

      {gateMode === "JOIN" && joined !== null && !changing ? (
        <View style={styles.joined} accessibilityLiveRegion="polite">
          <Ionicons name="business" size={18} color={colors.goldText} />
          <View style={styles.joinedText}>
            <Text style={styles.joinedName} numberOfLines={1}>
              {joined.name}
            </Text>
            <Text style={styles.joinedSub} numberOfLines={1}>
              {[joined.address, doctorsLabel(joined.doctorCount)].filter(Boolean).join(" · ")}
            </Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Change hospital" onPress={() => setChanging(true)} style={styles.change} hitSlop={4}>
            <Text style={styles.changeLabel}>Change</Text>
          </Pressable>
        </View>
      ) : null}

      {showList ? (
        <View style={styles.list}>
          <View style={styles.searchBox}>
            <Ionicons name="search-outline" size={18} color={colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search hospitals in this Micro-Area"
              placeholderTextColor={colors.placeholder}
              selectionColor={colors.goldFocus}
              autoCorrect={false}
              accessibilityLabel="Search hospitals"
              style={styles.searchInput}
            />
          </View>
          {microAreaId === null ? <Text style={styles.empty}>Choose a Micro-Area first.</Text> : null}
          {microAreaId !== null && isLoading ? <ActivityIndicator color={colors.goldText} style={styles.loader} /> : null}
          {microAreaId !== null && !isLoading && visible.length === 0 ? (
            <Text style={styles.empty}>{hospitals.length === 0 ? "No active Main Gate hospitals in this Micro-Area yet." : "No matches."}</Text>
          ) : null}
          {visible.map((hospital) => {
            const selected = joined?.id === hospital.id;
            return (
              <Pressable
                key={hospital.id}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={`Join ${hospital.name}`}
                onPress={() => {
                  setChanging(false);
                  setQuery("");
                  onJoin(hospital);
                }}
                style={({ pressed }) => [styles.option, selected && styles.optionSelected, pressed && styles.pressed]}
              >
                <Ionicons name="business-outline" size={18} color={colors.medallionCrimson} />
                <View style={styles.joinedText}>
                  <Text style={styles.optionName} numberOfLines={1}>
                    {hospital.name}
                  </Text>
                  <Text style={styles.joinedSub} numberOfLines={1}>
                    {[hospital.address, doctorsLabel(hospital.doctorCount)].filter(Boolean).join(" · ")}
                  </Text>
                </View>
                <Ionicons name={selected ? "checkmark-circle" : "add-circle-outline"} size={20} color={colors.goldText} />
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: spacing.xs },
  joined: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    padding: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.tabActivePill,
  },
  joinedText: { flex: 1, gap: 2 },
  joinedName: { ...typography.bodyStrong, color: colors.goldText },
  joinedSub: { ...typography.caption, color: colors.textSecondary },
  change: { minHeight: touchTarget.min, justifyContent: "center", paddingHorizontal: spacing.xs },
  changeLabel: { ...typography.label, color: colors.goldText },
  list: { gap: spacing.xxs, padding: spacing.xs, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    height: sizes.input,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderInput,
    backgroundColor: colors.surface,
  },
  searchInput: { flex: 1, height: "100%", padding: 0, ...typography.body, color: colors.text },
  loader: { paddingVertical: spacing.sm },
  empty: { ...typography.caption, color: colors.textSecondary, paddingVertical: spacing.xs, textAlign: "center" },
  option: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: touchTarget.comfortable, paddingHorizontal: spacing.xs, borderRadius: radii.sm },
  optionSelected: { backgroundColor: colors.surfaceTint },
  pressed: { backgroundColor: colors.surfaceTint },
  optionName: { ...typography.bodyStrong, color: colors.text },
  error: { ...typography.caption, color: colors.danger },
});
