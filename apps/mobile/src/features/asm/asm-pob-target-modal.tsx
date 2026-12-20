import Ionicons from "@expo/vector-icons/Ionicons";
import { MAX_MR_TARGET_EDITS, type MrProfileResponse, type MrProfileTarget } from "@dravya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Button } from "../../components/button";
import { SheetModal } from "../../components/sheet-modal";
import { useToast } from "../../components/toast";
import { endpoints } from "../../services/runtime";
import { colors, fontScale, radii, sizes, spacing, tabularNums, typography } from "../../theme/tokens";
import { formatInr } from "../performance/format";
import {
  applySavedTarget,
  describeTargetSaveError,
  formatMonthLabel,
  isUnchangedPobTarget,
  MR_PROFILE_QUERY_KEY,
  parsePobTargetInput,
  pobTargetInputValue,
} from "./asm-mr-profile";

type Props = {
  visible: boolean;
  mrId: string;
  mrName: string;
  /** `YYYY-MM`: the current or next IST month (the server rejects any other). */
  monthYear: string;
  /** The month's target, or null to create one. */
  target: MrProfileTarget | null;
  onClose: () => void;
};

/** Set / Edit POB Target sheet. The form remounts on every open, so it always starts from the saved value. */
export function AsmPobTargetModal({ visible, mrId, mrName, monthYear, target, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const editing = target !== null;
  return (
    <SheetModal visible={visible} title={editing ? "Edit POB Target" : "Set POB Target"} onClose={() => (busy ? undefined : onClose())}>
      {visible ? <TargetForm mrId={mrId} mrName={mrName} monthYear={monthYear} target={target} onClose={onClose} onBusyChange={setBusy} /> : null}
    </SheetModal>
  );
}

function TargetForm({
  mrId,
  mrName,
  monthYear,
  target,
  onClose,
  onBusyChange,
}: Omit<Props, "visible"> & { onBusyChange: (busy: boolean) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [raw, setRaw] = useState(() => pobTargetInputValue(target?.pob_target));
  const [touched, setTouched] = useState(false);
  const monthLabel = formatMonthLabel(monthYear);
  const editing = target !== null;

  const save = useMutation({
    mutationFn: (pobTarget: number) => endpoints.upsertMrMonthlyTarget({ mrUserId: mrId, monthYear, pobTarget }),
    onMutate: () => onBusyChange(true),
    onSettled: () => onBusyChange(false),
    onSuccess: async (saved) => {
      const key = [MR_PROFILE_QUERY_KEY, mrId, monthYear];
      queryClient.setQueryData<MrProfileResponse>(key, (old) =>
        old ? { ...old, target: applySavedTarget(old.target, saved.target, new Date().toISOString()) } : old,
      );
      toast.show(`POB target saved for ${monthLabel}.`, "info");
      onClose();
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });

  const parsed = parsePobTargetInput(raw);
  const unchanged = parsed.ok && isUnchangedPobTarget(parsed.value, target?.pob_target);
  const shownError = (touched && !parsed.ok ? parsed.error : null) ?? (save.error ? describeTargetSaveError(save.error) : null);
  const remaining = target?.edits_remaining ?? 0;
  const governance = editing
    ? `${remaining} ${remaining === 1 ? "edit" : "edits"} remaining for ${monthLabel}`
    : `Set once + up to ${MAX_MR_TARGET_EDITS} edits allowed`;

  const onChange = (next: string) => {
    setRaw(next);
    setTouched(true);
    if (save.error) save.reset();
  };

  const submit = () => {
    setTouched(true);
    if (!parsed.ok || unchanged || save.isPending) return;
    save.mutate(parsed.value);
  };

  return (
    <View style={styles.body}>
      <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {`${mrName} · ${monthLabel}`}
      </Text>
      <View style={styles.governance} accessibilityRole="text">
        <Ionicons name="shield-checkmark-outline" size={18} color={colors.goldText} />
        <Text style={styles.governanceText} maxFontSizeMultiplier={fontScale.header}>
          {governance}
        </Text>
      </View>
      <View style={[styles.inputRow, shownError !== null && styles.inputRowError]}>
        <Text style={styles.rupee} maxFontSizeMultiplier={fontScale.kpi}>
          ₹
        </Text>
        <TextInput
          value={raw}
          onChangeText={onChange}
          onSubmitEditing={submit}
          keyboardType="decimal-pad"
          returnKeyType="done"
          autoFocus
          maxLength={16}
          placeholder="0"
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.goldFocus}
          accessibilityLabel={`Monthly POB target for ${mrName}, in rupees`}
          style={styles.input}
          maxFontSizeMultiplier={fontScale.kpi}
        />
      </View>
      <Text style={styles.preview} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {[parsed.ok ? `${formatInr(parsed.value)} for ${monthLabel}` : null, target ? `Current ${formatInr(target.pob_target)}` : null]
          .filter(Boolean)
          .join(" · ") || " "}
      </Text>
      {shownError ? (
        <Text style={styles.error} accessibilityLiveRegion="polite" maxFontSizeMultiplier={fontScale.header}>
          {shownError}
        </Text>
      ) : unchanged ? (
        <Text style={styles.hint} maxFontSizeMultiplier={fontScale.header}>
          Enter a new amount to use an edit.
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button label="Cancel" variant="secondary" onPress={onClose} disabled={save.isPending} containerStyle={styles.flex} />
        <Button
          label={editing ? "Save Target" : "Set Target"}
          onPress={submit}
          loading={save.isPending}
          disabled={!parsed.ok || unchanged}
          containerStyle={styles.flex}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
  subtitle: { ...typography.body, color: colors.textSecondary, marginTop: -spacing.xs },
  governance: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.md,
    backgroundColor: colors.goldBadge,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  governanceText: { ...typography.label, color: colors.goldText, flex: 1 },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: sizes.input + spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.goldFocus,
  },
  inputRowError: { borderColor: colors.status.error.fg },
  rupee: { fontSize: 28, lineHeight: 34, fontWeight: "700", color: colors.goldText },
  input: { flex: 1, minWidth: 0, fontSize: 28, lineHeight: 34, fontWeight: "700", color: colors.text, paddingVertical: spacing.xs, ...tabularNums },
  preview: { ...typography.caption, ...tabularNums, color: colors.textSecondary },
  error: { ...typography.caption, color: colors.status.error.fg },
  hint: { ...typography.caption, color: colors.textMuted },
  actions: { flexDirection: "row", gap: spacing.xs, marginTop: spacing.xxs },
  flex: { flex: 1 },
});
