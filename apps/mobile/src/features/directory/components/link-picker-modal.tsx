import Ionicons from "@expo/vector-icons/Ionicons";
import type { ChemistLinkTier } from "@dravya/shared";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { SheetModal } from "../../../components/sheet-modal";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, radii, spacing, tabularNums, touchTarget, typography } from "../../../theme/tokens";
import { defaultLinkTier, type LinkCandidate } from "../link-requests";
import { distanceLabel } from "../tiered-links";
import { TierPills } from "./tier-pills";

type Props = {
  visible: boolean;
  title: string;
  /** Same-Area candidates for the search text, in range first (the rules live in ../link-requests). */
  candidatesFor: (query: string) => LinkCandidate[];
  submitting: boolean;
  error: string | null;
  onSubmit: (id: string, tier: ChemistLinkTier) => unknown;
  onClose: () => void;
};

type Picked = { candidate: LinkCandidate; tier: ChemistLinkTier };

/**
 * `+ Link` picker: every eligible Doctor / Chemist of the Area with its distance; anything beyond 200 m is listed but
 * blocked. Picking one shows the Primary | Secondary | Territory choice, then files the ASM-approval request.
 */
export function LinkPickerModal({ visible, title, candidatesFor, submitting, error, onSubmit, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [wasVisible, setWasVisible] = useState(visible);
  const candidates = useMemo(() => candidatesFor(query), [candidatesFor, query]);
  const send = useSinglePress((choice: Picked) => onSubmit(choice.candidate.id, choice.tier));

  // Closed from outside (request sent): start fresh next time.
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (!visible) {
      setQuery("");
      setPicked(null);
    }
  }

  const close = () => {
    setQuery("");
    setPicked(null);
    onClose();
  };

  return (
    <SheetModal visible={visible} title={title} onClose={close}>
      <View style={styles.search}>
        <Ionicons name="search-outline" size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search by name or Micro-Area"
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.goldFocus}
          autoCorrect={false}
          accessibilityLabel="Search eligible entities"
          style={styles.searchInput}
        />
      </View>
      <Text style={styles.note}>Links must be within 200m for every tier. Your ASM approves a link before it takes effect.</Text>
      {error ? <Banner tone="danger" message={error} /> : null}

      <ScrollView style={styles.list} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {candidates.length === 0 ? <Text style={styles.empty}>{query.trim() === "" ? "Nobody in this Area can be linked right now." : "No match in this Area."}</Text> : null}
        {candidates.map((candidate) => {
          const selected = picked?.candidate.id === candidate.id;
          return (
            <Pressable
              key={candidate.id}
              accessibilityRole="radio"
              accessibilityState={{ selected, disabled: !candidate.selectable || submitting }}
              accessibilityLabel={`${candidate.label}, ${candidate.blockedReason ?? distanceLabel(candidate.distanceMeters)}`}
              disabled={!candidate.selectable || submitting}
              onPress={() => setPicked({ candidate, tier: defaultLinkTier(candidate) })}
              style={({ pressed }) => [styles.option, selected && styles.optionSelected, pressed && styles.pressed]}
            >
              <View style={styles.optionText}>
                <Text style={[styles.optionTitle, !candidate.selectable && styles.muted]} numberOfLines={1}>
                  {candidate.label}
                </Text>
                {candidate.sublabel ? (
                  <Text style={styles.optionSub} numberOfLines={1}>
                    {candidate.sublabel}
                  </Text>
                ) : null}
              </View>
              <Text style={[styles.distance, !candidate.selectable && styles.muted]} numberOfLines={1}>
                {candidate.blockedReason ?? distanceLabel(candidate.distanceMeters)}
              </Text>
              {candidate.selectable ? (
                <Ionicons name={selected ? "radio-button-on" : "radio-button-off"} size={20} color={selected ? colors.goldText : colors.textMuted} />
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>

      {picked ? (
        <View style={styles.footer}>
          <Text style={styles.footerLabel} numberOfLines={1}>{`Link tier for ${picked.candidate.label}`}</Text>
          <TierPills
            value={picked.tier}
            primaryAllowed={picked.candidate.primaryAllowed}
            onChange={(tier) => setPicked((current) => (current ? { ...current, tier } : current))}
            partnerName={picked.candidate.label}
          />
          {!picked.candidate.primaryAllowed ? <Text style={styles.optionSub}>This doctor already has a Primary chemist.</Text> : null}
          <Button label="Send link request" onPress={() => send(picked)} loading={submitting} disabled={submitting} />
        </View>
      ) : null}
    </SheetModal>
  );
}

const styles = StyleSheet.create({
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
  note: { ...typography.caption, color: colors.textSecondary },
  list: { flexGrow: 0, maxHeight: 300 },
  empty: { ...typography.body, color: colors.textSecondary, paddingVertical: spacing.md, textAlign: "center" },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: touchTarget.min + 8,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.xxs,
    borderTopWidth: 1,
    borderTopColor: colors.hairlineWarm,
  },
  optionSelected: { backgroundColor: colors.surfaceTint },
  pressed: { opacity: 0.85 },
  optionText: { flex: 1, gap: 1 },
  optionTitle: { ...typography.bodyStrong, color: colors.text },
  optionSub: { ...typography.caption, color: colors.textSecondary },
  distance: { flexShrink: 0, maxWidth: "45%", ...typography.label, ...tabularNums, color: colors.status.success.fg },
  muted: { color: colors.textMuted },
  footer: { gap: spacing.xs, paddingTop: spacing.xs, borderTopWidth: 1, borderTopColor: colors.border },
  footerLabel: { ...typography.label, color: colors.textSecondary },
});
