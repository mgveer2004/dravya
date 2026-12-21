import Ionicons from "@expo/vector-icons/Ionicons";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { Badge } from "../../components/home-ui";
import { PressableScale } from "../../components/pressable-scale";
import { SheetModal } from "../../components/sheet-modal";
import { useToast } from "../../components/toast";
import { endpoints } from "../../services/runtime";
import { colors, fontScale, radii, spacing, tabularNums, touchTarget, typography } from "../../theme/tokens";
import type { AsmZoneArea } from "./asm-areas";
import { MR_PROFILE_QUERY_KEY } from "./asm-mr-profile";
import { SheetAction, SheetConfirm } from "./asm-sheet-action";
import type { TeamRosterRow } from "./asm-team-roster";
import { assignCandidates, describeAreaAssignmentError, isAreaOccupied, swapConfirmMessage, unassignConfirmMessage } from "./asm-territories";

const PICKER_MAX_HEIGHT_FRACTION = 0.45;

type Step = { kind: "menu" } | { kind: "pick" } | { kind: "confirmSwap"; next: TeamRosterRow } | { kind: "confirmUnassign" };
type Change = { kind: "assign"; mrId: string; mrName: string } | { kind: "unassign" };

type AsmAreaManageSheetProps = {
  /** The Area being managed; null closes the sheet. */
  area: AsmZoneArea | null;
  /** Direct-report MRs from the cached roster (MRs with no Area included). */
  roster: readonly TeamRosterRow[];
  onClose: () => void;
  onViewProfile: (mrId: string) => void;
  /** Refresh ASM Home + territory after a change. */
  onChanged: () => Promise<void>;
};

/** Per-Area `•••` sheet: Assign MR (vacant), or Swap / Unassign / View MR Profile (occupied). Remounts per Area. */
export function AsmAreaManageSheet({ area, roster, onClose, onViewProfile, onChanged }: AsmAreaManageSheetProps) {
  const [busy, setBusy] = useState(false);
  const close = () => (busy ? undefined : onClose());
  return (
    <SheetModal
      visible={area !== null}
      title={area ? (area.code ?? area.name) : "Manage Area"}
      onClose={close}
      headerRight={
        <PressableScale accessibilityLabel="Close manage area" onPress={close} hitSlop={4} style={styles.close}>
          <Ionicons name="close" size={22} color={colors.text} />
        </PressableScale>
      }
    >
      {area ? (
        <ManageFlow key={area.id} area={area} roster={roster} onClose={onClose} onViewProfile={onViewProfile} onChanged={onChanged} onBusyChange={setBusy} />
      ) : null}
    </SheetModal>
  );
}

function ManageFlow({
  area,
  roster,
  onClose,
  onViewProfile,
  onChanged,
  onBusyChange,
}: Omit<AsmAreaManageSheetProps, "area"> & { area: AsmZoneArea; onBusyChange: (busy: boolean) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [step, setStep] = useState<Step>({ kind: "menu" });
  const occupied = isAreaOccupied(area);
  const currentMrName = area.mrName ?? "the current MR";
  const areaCode = area.code ?? area.name;

  const change = useMutation({
    mutationFn: async (next: Change): Promise<void> => {
      if (next.kind === "assign") await endpoints.assignAreaMr(area.id, next.mrId);
      else await endpoints.unassignAreaMr(area.id);
    },
    onMutate: () => onBusyChange(true),
    onSettled: () => onBusyChange(false),
    onSuccess: async (_result, next) => {
      toast.show(
        next.kind === "unassign" ? `${areaCode} is now vacant.` : occupied ? `${areaCode} moved to ${next.mrName}.` : `${areaCode} assigned to ${next.mrName}.`,
        "info",
      );
      onClose();
      await Promise.allSettled([onChanged(), queryClient.invalidateQueries({ queryKey: [MR_PROFILE_QUERY_KEY] })]);
    },
    onError: (err) => {
      const mapped = describeAreaAssignmentError(err);
      if (!mapped.refresh) return;
      toast.show(mapped.message, "warning");
      onClose();
      void onChanged().catch(() => undefined);
    },
  });
  const error = change.error ? describeAreaAssignmentError(change.error).message : null;
  const go = (next: Step) => {
    change.reset();
    setStep(next);
  };

  if (step.kind === "pick") {
    return (
      <MrPicker
        title={occupied ? `Move ${areaCode} to…` : `Assign ${areaCode} to…`}
        rows={roster}
        currentMrId={area.mrId}
        pendingMrId={change.isPending && change.variables?.kind === "assign" ? change.variables.mrId : null}
        error={error}
        onBack={() => go({ kind: "menu" })}
        onPick={(row) => (occupied ? go({ kind: "confirmSwap", next: row }) : change.mutate({ kind: "assign", mrId: row.mrId, mrName: row.fullName }))}
      />
    );
  }
  if (step.kind === "confirmSwap") {
    return (
      <SheetConfirm
        message={swapConfirmMessage(area, currentMrName, step.next.fullName)}
        confirmLabel="Move Area"
        busy={change.isPending}
        error={error}
        onCancel={() => go({ kind: "pick" })}
        onConfirm={() => change.mutate({ kind: "assign", mrId: step.next.mrId, mrName: step.next.fullName })}
      />
    );
  }
  if (step.kind === "confirmUnassign") {
    return (
      <SheetConfirm
        message={unassignConfirmMessage(area, currentMrName)}
        confirmLabel="Make Vacant"
        tone="danger"
        busy={change.isPending}
        error={error}
        onCancel={() => go({ kind: "menu" })}
        onConfirm={() => change.mutate({ kind: "unassign" })}
      />
    );
  }

  return (
    <View style={styles.menu}>
      <View style={styles.summary}>
        <Text style={styles.summaryName} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {area.name}
        </Text>
        {occupied ? (
          <Badge label={currentMrName} tone="success" icon="person-outline" />
        ) : (
          <Badge label="Vacant" tone="warning" icon="alert-circle-outline" />
        )}
      </View>
      {occupied && area.mrId ? (
        <>
          <SheetAction icon="swap-horizontal-outline" label="Swap / Reassign Area" description={`Hand ${areaCode} to another MR on your team`} onPress={() => go({ kind: "pick" })} />
          <SheetAction icon="remove-circle-outline" label="Unassign Area" description={`Make ${areaCode} vacant`} tone="danger" onPress={() => go({ kind: "confirmUnassign" })} />
          <SheetAction
            icon="person-circle-outline"
            label="View MR Profile"
            description={currentMrName}
            onPress={() => {
              const mrId = area.mrId;
              onClose();
              if (mrId) onViewProfile(mrId);
            }}
          />
        </>
      ) : (
        <SheetAction icon="person-add-outline" label="Assign MR" description="Pick an MR from your direct team" onPress={() => go({ kind: "pick" })} />
      )}
    </View>
  );
}

type MrPickerProps = {
  title: string;
  rows: readonly TeamRosterRow[];
  currentMrId: string | null;
  pendingMrId: string | null;
  error: string | null;
  onBack: () => void;
  onPick: (row: TeamRosterRow) => void;
};

function MrPicker({ title, rows, currentMrId, pendingMrId, error, onBack, onPick }: MrPickerProps) {
  const { height } = useWindowDimensions();
  const [query, setQuery] = useState("");
  const candidates = assignCandidates(rows, currentMrId, query);
  const busy = pendingMrId !== null;
  const emptyMessage =
    rows.filter((row) => row.mrId !== currentMrId).length === 0
      ? "No other MRs on your team yet. Add one from My Team."
      : `No MRs match "${query.trim()}"`;

  return (
    <View style={styles.picker}>
      <View style={styles.pickerHead}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} disabled={busy} hitSlop={4} style={styles.back}>
          <Ionicons name="arrow-back" size={20} color={colors.text} />
        </Pressable>
        <Text style={styles.pickerTitle} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
          {title}
        </Text>
      </View>
      <View style={styles.search}>
        <Ionicons name="search" size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search MR name, ID or area..."
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.goldFocus}
          style={styles.searchInput}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          accessibilityLabel="Search MRs"
          maxFontSizeMultiplier={fontScale.header}
        />
      </View>
      {error ? (
        <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite" maxFontSizeMultiplier={fontScale.header}>
          {error}
        </Text>
      ) : null}
      <ScrollView style={{ maxHeight: Math.round(height * PICKER_MAX_HEIGHT_FRACTION) }} contentContainerStyle={styles.pickerList} keyboardShouldPersistTaps="handled">
        {candidates.length === 0 ? <Text style={styles.empty}>{emptyMessage}</Text> : null}
        {candidates.map((row) => (
          <PressableScale
            key={row.mrId}
            accessibilityRole="button"
            accessibilityLabel={`${row.fullName}${row.employeeCode ? `, ${row.employeeCode}` : ""}. ${row.areaCodeLabel}`}
            accessibilityState={{ disabled: busy, busy: pendingMrId === row.mrId }}
            disabled={busy}
            onPress={() => onPick(row)}
            style={styles.candidate}
          >
            <View style={styles.avatar}>
              <Text style={styles.initials} maxFontSizeMultiplier={fontScale.header}>
                {row.initials}
              </Text>
            </View>
            <View style={styles.candidateText}>
              <Text style={styles.candidateName} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {row.fullName}
              </Text>
              <Text style={styles.candidateMeta} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
                {[row.employeeCode, row.areaCodeLabel].filter(Boolean).join(" · ")}
              </Text>
            </View>
            {pendingMrId === row.mrId ? <ActivityIndicator color={colors.goldText} /> : <Ionicons name="chevron-forward" size={16} color={colors.chevronMuted} />}
          </PressableScale>
        ))}
      </ScrollView>
    </View>
  );
}

const AVATAR_SIZE = 36;

const styles = StyleSheet.create({
  close: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginRight: -spacing.xs },
  menu: { gap: spacing.xs, paddingBottom: spacing.xxs },
  summary: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: -spacing.xs, marginBottom: spacing.xxs },
  summaryName: { ...typography.body, color: colors.textSecondary, flexShrink: 1 },
  picker: { gap: spacing.sm },
  pickerHead: { flexDirection: "row", alignItems: "center", gap: spacing.xxs, marginTop: -spacing.xs },
  back: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginLeft: -spacing.sm },
  pickerTitle: { ...typography.heading, color: colors.text, flex: 1 },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceInput,
    borderWidth: 1,
    borderColor: colors.borderInput,
  },
  searchInput: { flex: 1, minWidth: 0, ...typography.body, color: colors.text, paddingVertical: spacing.xs },
  error: { ...typography.caption, color: colors.status.error.fg },
  pickerList: { gap: spacing.xs, paddingBottom: spacing.xs },
  empty: { ...typography.body, color: colors.textMuted, paddingVertical: spacing.xs },
  candidate: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: touchTarget.comfortable + spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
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
  initials: { ...typography.label, color: colors.goldText },
  candidateText: { flex: 1, minWidth: 0, gap: 2 },
  candidateName: { ...typography.bodyStrong, color: colors.text },
  candidateMeta: { ...typography.caption, ...tabularNums, color: colors.textMuted },
});
