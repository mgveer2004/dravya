import Ionicons from "@expo/vector-icons/Ionicons";
import type { CreateUserRequest } from "@dravya/shared";
import { useMutation } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { Button } from "../../components/button";
import { PressableScale } from "../../components/pressable-scale";
import { SheetModal } from "../../components/sheet-modal";
import { TextField } from "../../components/text-field";
import { useToast } from "../../components/toast";
import { useTerritory } from "../../home/use-home-data";
import { endpoints } from "../../services/runtime";
import { colors, fontScale, radii, spacing, touchTarget, typography } from "../../theme/tokens";
import {
  ALL_OCCUPIED_NOTE,
  assignAreasSequentially,
  buildAddMrOutcome,
  CREDENTIALS_NOTE,
  describeAddMrError,
  emailSentNote,
  extractVacantAreas,
  formatMrCredentialsShareText,
  NO_AREAS_NOTE,
  partitionStillVacant,
  validateAddMrForm,
  vacantAreasNotice,
  type AddMrFormInput,
  type AddMrOutcome,
} from "./asm-add-mr";
import { describeAreaAssignmentError } from "./asm-territories";

const MONO = Platform.select({ ios: "Menlo", default: "monospace" });
const TAKEN_MEANWHILE = "Assigned to another MR meanwhile.";

type AsmAddMrSheetProps = {
  visible: boolean;
  onClose: () => void;
  /** Refresh ASM Home + territory so the new MR (and any Area they took) shows at once. */
  onCreated: () => Promise<void>;
};

/** `+ Add MR` sheet on My Team. The form remounts on every open, so it never shows a previous MR's credentials. */
export function AsmAddMrSheet({ visible, onClose, onCreated }: AsmAddMrSheetProps) {
  const [busy, setBusy] = useState(false);
  const close = () => (busy ? undefined : onClose());
  return (
    <SheetModal
      visible={visible}
      title="Add MR"
      onClose={close}
      expand
      headerRight={
        <PressableScale accessibilityLabel="Close Add MR" onPress={close} hitSlop={4} style={styles.close}>
          <Ionicons name="close" size={22} color={colors.text} />
        </PressableScale>
      }
    >
      {visible ? <AddMrFlow onClose={onClose} onCreated={onCreated} onBusyChange={setBusy} /> : null}
    </SheetModal>
  );
}

function AddMrFlow({ onClose, onCreated, onBusyChange }: Omit<AsmAddMrSheetProps, "visible"> & { onBusyChange: (busy: boolean) => void }) {
  const toast = useToast();
  const territory = useTerritory();
  const territoryData = territory.loaded?.data ?? null;
  const vacant = useMemo(() => extractVacantAreas(territoryData), [territoryData]);
  const notice = vacantAreasNotice(territoryData);
  const [form, setForm] = useState<AddMrFormInput>({ fullName: "", phone: "", email: "" });
  const [submitted, setSubmitted] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<AddMrOutcome | null>(null);
  const validation = validateAddMrForm(form);

  const create = useMutation({
    mutationFn: async (body: CreateUserRequest): Promise<AddMrOutcome> => {
      const created = await endpoints.createMr(body);
      // From here on the MR exists: nothing below may throw, or the one-time password would be lost.
      const chosen = vacant.filter((area) => selectedIds.includes(area.id));
      if (chosen.length === 0) return buildAddMrOutcome(created);
      const fresh = await territory
        .refetch()
        .then((result) => (result.data && !result.data.fromCache ? result.data.data : null))
        .catch(() => null);
      const { stillVacant, taken } = partitionStillVacant(chosen, fresh);
      const result = await assignAreasSequentially(
        stillVacant,
        (areaId) => endpoints.assignAreaMr(areaId, created.user.id),
        (err) => describeAreaAssignmentError(err).message,
      );
      return buildAddMrOutcome(created, { assigned: result.assigned, failed: [...taken.map((area) => ({ area, reason: TAKEN_MEANWHILE })), ...result.failed] });
    },
    onMutate: () => onBusyChange(true),
    onSettled: () => onBusyChange(false),
    onSuccess: (result) => {
      setOutcome(result);
      toast.show(`${result.fullName} added to your team.`, "info");
      void onCreated().catch(() => undefined);
    },
  });

  if (outcome) return <AddMrSuccess outcome={outcome} onDone={onClose} />;

  const errors = submitted && !validation.ok ? validation.errors : {};
  const apiError = create.error ? describeAddMrError(create.error) : null;
  const update = (field: keyof AddMrFormInput) => (value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (create.error) create.reset();
  };
  const toggleArea = (areaId: string) =>
    setSelectedIds((prev) => (prev.includes(areaId) ? prev.filter((id) => id !== areaId) : [...prev, areaId]));
  const submit = () => {
    setSubmitted(true);
    if (!validation.ok || create.isPending) return;
    create.mutate(validation.body);
  };

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <Text style={styles.section} maxFontSizeMultiplier={fontScale.header}>
        MR Details
      </Text>
      <TextField
        label="Full Name"
        value={form.fullName}
        onChangeText={update("fullName")}
        placeholder="e.g. Asha Rao"
        autoCapitalize="words"
        autoComplete="name"
        textContentType="name"
        maxLength={120}
        returnKeyType="next"
        editable={!create.isPending}
        error={errors.fullName}
      />
      <TextField
        label="Mobile Number"
        value={form.phone}
        onChangeText={update("phone")}
        placeholder="98765 43210"
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
        maxLength={16}
        editable={!create.isPending}
        error={errors.phone}
      />
      <TextField
        label="Email"
        value={form.email}
        onChangeText={update("email")}
        placeholder="name@company.com"
        keyboardType="email-address"
        autoCapitalize="none"
        autoComplete="email"
        textContentType="emailAddress"
        maxLength={254}
        editable={!create.isPending}
        error={errors.email ?? (apiError?.field === "email" ? apiError.message : null)}
      />
      <View style={styles.caption}>
        <Ionicons name="information-circle-outline" size={16} color={colors.textMuted} />
        <Text style={styles.captionText} maxFontSizeMultiplier={fontScale.header}>
          Employee ID is generated automatically. The MR will set a new password on first login.
        </Text>
      </View>

      <View style={styles.divider} />
      <Text style={styles.section} maxFontSizeMultiplier={fontScale.header}>
        Assign Territory
      </Text>
      <Text style={styles.sectionHint} maxFontSizeMultiplier={fontScale.header}>
        Optional · Vacant areas only
      </Text>
      {notice ? (
        <View style={styles.note}>
          <Ionicons name="map-outline" size={16} color={colors.textSecondary} />
          <Text style={styles.noteText} maxFontSizeMultiplier={fontScale.header}>
            {notice === "ALL_OCCUPIED" ? ALL_OCCUPIED_NOTE : NO_AREAS_NOTE}
          </Text>
        </View>
      ) : (
        <View style={styles.chips}>
          <Chip label="Skip for now (Assign later)" selected={selectedIds.length === 0} disabled={create.isPending} onPress={() => setSelectedIds([])} />
          {vacant.map((area) => (
            <Chip
              key={area.id}
              label={area.label}
              selected={selectedIds.includes(area.id)}
              disabled={create.isPending}
              onPress={() => toggleArea(area.id)}
            />
          ))}
        </View>
      )}

      {apiError && apiError.field === undefined ? (
        <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite" maxFontSizeMultiplier={fontScale.header}>
          {apiError.message}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button label="Cancel" variant="secondary" onPress={onClose} disabled={create.isPending} containerStyle={styles.flex} />
        <Button label="Add MR" leadingIcon="person-add-outline" onPress={submit} loading={create.isPending} containerStyle={styles.flex} />
      </View>
    </ScrollView>
  );
}

function Chip({ label, selected, disabled, onPress }: { label: string; selected: boolean; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={[styles.chip, selected && styles.chipSelected]}
    >
      {selected ? <Ionicons name="checkmark" size={14} color={colors.goldText} /> : null}
      <Text style={[styles.chipText, selected && styles.chipTextSelected]} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
    </Pressable>
  );
}

function AddMrSuccess({ outcome, onDone }: { outcome: AddMrOutcome; onDone: () => void }) {
  const toast = useToast();
  const password = outcome.temporaryPassword;

  const share = async () => {
    if (!password) return;
    try {
      await Share.share({
        message: formatMrCredentialsShareText({
          fullName: outcome.fullName,
          employeeCode: outcome.employeeCode,
          email: outcome.email,
          temporaryPassword: password,
          areas: outcome.assignedAreas,
        }),
      });
    } catch {
      toast.show("Couldn't open the share sheet. Note the credentials down instead.", "warning");
    }
  };

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
      {outcome.mode === "CREDENTIALS" && password ? (
        <View style={styles.credentials} accessibilityRole="summary">
          <View style={styles.credentialsHead}>
            <Ionicons name="key-outline" size={18} color={colors.espressoGold} />
            <Text style={styles.credentialsTitle} maxFontSizeMultiplier={fontScale.header}>
              One-time login credentials
            </Text>
          </View>
          <CredentialRow label="Full Name" value={outcome.fullName} />
          <CredentialRow label="Employee ID (Login ID)" value={outcome.loginId} mono />
          <CredentialRow label="Temporary Password" value={password} mono selectable />
          <Text style={styles.credentialsNote} maxFontSizeMultiplier={fontScale.header}>
            {CREDENTIALS_NOTE}
          </Text>
          <Button label="Share Credentials" leadingIcon="share-outline" variant="tint" onPress={() => void share()} />
        </View>
      ) : (
        <View style={[styles.sent, outcome.mode === "EMAIL_NOT_SENT" && styles.sentWarning]}>
          <View style={styles.sentHead}>
            <Ionicons
              name={outcome.mode === "EMAIL_SENT" ? "mail-open-outline" : "alert-circle-outline"}
              size={20}
              color={outcome.mode === "EMAIL_SENT" ? colors.status.success.fg : colors.status.warning.fg}
            />
            <Text style={[styles.sentTitle, outcome.mode === "EMAIL_NOT_SENT" && styles.warningTitle]} maxFontSizeMultiplier={fontScale.header}>
              MR added
            </Text>
          </View>
          <SentRow label="Full Name" value={outcome.fullName} />
          <SentRow label="Employee ID" value={outcome.employeeCode ?? "—"} />
          <Text style={styles.sentNote} maxFontSizeMultiplier={fontScale.header}>
            {outcome.mode === "EMAIL_SENT"
              ? emailSentNote(outcome.email)
              : `The welcome email to ${outcome.email} couldn't be sent. Contact the Dravya Admin to issue this MR's login credentials.`}
          </Text>
        </View>
      )}

      {outcome.assignedAreas.length > 0 ? (
        <View style={styles.areaLine}>
          <Ionicons name="location-outline" size={16} color={colors.goldText} />
          <Text style={styles.areaLineText} maxFontSizeMultiplier={fontScale.header}>
            {`Assigned: ${outcome.assignedAreas.join(", ")}`}
          </Text>
        </View>
      ) : null}
      {outcome.failedAreas.length > 0 ? (
        <View style={styles.warning} accessibilityRole="alert">
          <Ionicons name="warning-outline" size={18} color={colors.status.warning.fg} />
          <View style={styles.flex}>
            <Text style={styles.warningTitle} maxFontSizeMultiplier={fontScale.header}>
              {outcome.failedAreas.length === 1 ? "1 area still needs assignment" : `${outcome.failedAreas.length} areas still need assignment`}
            </Text>
            {outcome.failedAreas.map((failure) => (
              <Text key={failure.label} style={styles.warningText} maxFontSizeMultiplier={fontScale.header}>
                {`${failure.label} — ${failure.reason}`}
              </Text>
            ))}
            <Text style={styles.warningText} maxFontSizeMultiplier={fontScale.header}>
              Assign it from Territory & Handovers.
            </Text>
          </View>
        </View>
      ) : null}
      <Button label="Done" onPress={onDone} />
    </ScrollView>
  );
}

function CredentialRow({ label, value, mono = false, selectable = false }: { label: string; value: string; mono?: boolean; selectable?: boolean }) {
  return (
    <View style={styles.credentialRow} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.credentialLabel} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
      <Text style={[styles.credentialValue, mono && styles.mono]} selectable={selectable} maxFontSizeMultiplier={fontScale.header}>
        {value}
      </Text>
    </View>
  );
}

function SentRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.sentRow} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.sentLabel} maxFontSizeMultiplier={fontScale.header}>
        {label}
      </Text>
      <Text style={styles.sentValue} numberOfLines={1} maxFontSizeMultiplier={fontScale.header}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  close: { width: touchTarget.min, height: touchTarget.min, alignItems: "center", justifyContent: "center", marginRight: -spacing.xs },
  scroll: { flexGrow: 0 },
  body: { gap: spacing.sm, paddingBottom: spacing.xs },
  section: { ...typography.eyebrow, color: colors.goldText },
  sectionHint: { ...typography.caption, color: colors.textMuted, marginTop: -spacing.xs },
  caption: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  captionText: { ...typography.caption, color: colors.textMuted, flex: 1 },
  divider: { height: 1, backgroundColor: colors.hairlineWarm, marginVertical: spacing.xxs },
  note: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.sectionSheet,
    borderWidth: 1,
    borderColor: colors.borderWarm,
  },
  noteText: { ...typography.body, color: colors.textSecondary, flex: 1 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
    minHeight: 40,
    maxWidth: "100%",
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderInput,
  },
  chipSelected: { backgroundColor: colors.goldBadge, borderColor: colors.goldBorder },
  chipText: { ...typography.label, color: colors.textSecondary, flexShrink: 1 },
  chipTextSelected: { color: colors.goldText },
  error: { ...typography.caption, color: colors.status.error.fg },
  actions: { flexDirection: "row", gap: spacing.xs, marginTop: spacing.xxs },
  credentials: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.espresso,
    borderWidth: 1,
    borderColor: colors.espressoBorder,
  },
  credentialsHead: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  credentialsTitle: { ...typography.eyebrow, color: colors.espressoGold },
  credentialRow: { gap: 2, paddingTop: spacing.xs, borderTopWidth: 1, borderTopColor: colors.espressoDivider },
  credentialLabel: { ...typography.micro, color: colors.onEspressoMuted },
  credentialValue: { ...typography.heading, color: colors.onEspresso },
  mono: { fontFamily: MONO, fontWeight: "700", color: colors.espressoGold, letterSpacing: 0.5 },
  credentialsNote: { ...typography.caption, color: colors.onEspressoMuted },
  sent: {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.status.success.bg,
    borderWidth: 1,
    borderColor: colors.status.success.border,
  },
  sentWarning: { backgroundColor: colors.status.warning.bg, borderColor: colors.status.warning.border },
  sentHead: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  sentTitle: { ...typography.heading, color: colors.status.success.fg },
  sentRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  sentLabel: { ...typography.caption, color: colors.textSecondary },
  sentValue: { ...typography.bodyStrong, color: colors.text, flexShrink: 1 },
  sentNote: { ...typography.body, color: colors.text },
  areaLine: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  areaLineText: { ...typography.body, color: colors.textSecondary, flex: 1 },
  warning: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.status.warning.bg,
    borderWidth: 1,
    borderColor: colors.status.warning.border,
  },
  warningTitle: { ...typography.bodyStrong, color: colors.status.warning.fg },
  warningText: { ...typography.caption, color: colors.text },
});
