import Ionicons from "@expo/vector-icons/Ionicons";
import { isSpecialty } from "@dravya/shared";
import { useCallback, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { ChipSelect } from "../../../components/chip-select";
import { OptionPickerField } from "../../../components/option-picker-field";
import { SegmentedControl } from "../../../components/segmented-control";
import { TextField } from "../../../components/text-field";
import { useToast } from "../../../components/toast";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, radii, spacing, typography } from "../../../theme/tokens";
import {
  buildEntityPreview,
  doctorPoint,
  EMPTY_DOCTOR_DRAFT,
  isDoctorPinReady,
  isJoiningHospital,
  isLinkSectionVisible,
  joinHospital,
  setDispensing,
  setFacilityType,
  setGateMode,
  SPECIALTY_OPTIONS,
  validateDoctorDraft,
  type DoctorDraft,
  type DoctorField,
  type FieldErrors,
} from "../add-entity";
import { sanitizeSelection, type RestoredDoctorDraft } from "../draft-storage";
import { findDoctorDuplicates } from "../duplicate-detection";
import type { DirectoryChemist, DirectoryDoctor } from "../models";
import { CLINIC_TIER_OPTIONS, DISPENSING_NOTE, DISPENSING_OPTIONS, GENDER_OPTIONS, OPD_OPTIONS, QUALIFICATION_OPTIONS } from "../profile-options";
import { describeCreateError } from "../submit-errors";
import { submitNotice, type ApprovalCopy, type SubmitNotice } from "../submit-entity";
import { EMPTY_SELECTION, type TerritorySelection, type TerritoryTree } from "../territory-picker";
import { chemistLinkOptions, LINK_OUT_OF_RANGE_FORM_MESSAGE, outOfRangeSelections, pruneSelections, setChemistLinkTier, toggleChemistLink } from "../tiered-links";
import { draftStore, useMainGateHospitals } from "../use-directory-data";
import { useDraftPersistence } from "../use-draft-persistence";
import { ConsentField } from "./consent-field";
import { ContactFields } from "./contact-fields";
import { DraftBanner } from "./draft-banner";
import { DuplicateAlertCard } from "./duplicate-alert-card";
import { FormSection } from "./form-section";
import { GpsPinField } from "./gps-pin-field";
import { HospitalJoinPicker } from "./hospital-join-picker";
import { PinModeCards } from "./pin-mode-cards";
import { TerritoryPickerFields } from "./territory-picker-fields";
import { TieredLinkSection } from "./tiered-link-section";
import { useAddEntitySubmit } from "./use-add-entity-submit";
import { useInitialTerritory } from "./use-initial-territory";

type Props = {
  tree: TerritoryTree;
  doctors: readonly DirectoryDoctor[];
  chemists: readonly DirectoryChemist[];
  onSubmitted: (notice: SubmitNotice) => void;
  /** Overrides the ASM-approval wording; the MR Add Doctor screen never passes it. */
  approvalCopy?: ApprovalCopy;
};

export function AddDoctorForm({ tree, doctors, chemists, onSubmitted, approvalCopy }: Props) {
  const [draft, setDraft] = useState<DoctorDraft>(EMPTY_DOCTOR_DRAFT);
  const [selection, setSelection] = useState<TerritorySelection>(EMPTY_SELECTION);
  const [errors, setErrors] = useState<FieldErrors<DoctorField>>({});
  const [chemistQuery, setChemistQuery] = useState("");
  const [pendingJoinId, setPendingJoinId] = useState<string | null>(null);
  const toast = useToast();
  const entity = useAddEntitySubmit();
  useInitialTerritory(tree, selection, setSelection);

  const { hospitals, isLoading: hospitalsLoading } = useMainGateHospitals(selection.microAreaId, doctors);

  const formValue = useMemo(() => ({ draft, selection }), [draft, selection]);
  const restore = useCallback(
    (stored: RestoredDoctorDraft) => {
      const areaIds = new Set(tree.areas.map((area) => area.id));
      const microIds = new Set(tree.areas.flatMap((area) => area.microAreas.map((micro) => micro.id)));
      const restoredSelection = sanitizeSelection(stored.selection, areaIds, microIds);
      const sameMicroArea = restoredSelection.microAreaId !== null && restoredSelection.microAreaId === stored.selection.microAreaId;
      setDraft({ ...stored.draft, microAreaId: restoredSelection.microAreaId, linkedChemists: sameMicroArea ? stored.draft.linkedChemists : [] });
      setSelection(restoredSelection);
      setPendingJoinId(sameMicroArea ? stored.joinedHospitalId : null);
    },
    [tree],
  );
  const persistence = useDraftPersistence({
    value: formValue,
    load: draftStore.loadDoctor,
    save: (value) => draftStore.saveDoctor(value.draft, value.selection),
    clear: () => draftStore.clear("doctor"),
    onRestore: restore,
  });

  // A restored "Join Existing Hospital" draft keeps only the hospital id: re-attach it once the live list arrives.
  if (pendingJoinId !== null && !hospitalsLoading) {
    const hospital = hospitals.find((candidate) => candidate.id === pendingJoinId);
    setPendingJoinId(null);
    if (hospital) setDraft((current) => joinHospital(current, hospital));
  }

  const patch = (change: Partial<DoctorDraft>) => setDraft((current) => ({ ...current, ...change }));

  const joining = isJoiningHospital(draft);
  const point = useMemo(
    () => doctorPoint({ facilityType: draft.facilityType, gateMode: draft.gateMode, joinedHospital: draft.joinedHospital, pin: draft.pin }),
    [draft.facilityType, draft.gateMode, draft.joinedHospital, draft.pin],
  );
  const linkOptions = useMemo(
    () => chemistLinkOptions(chemists, { microAreaId: selection.microAreaId, pin: point, query: chemistQuery, selected: draft.linkedChemists }),
    [chemists, selection.microAreaId, point, chemistQuery, draft.linkedChemists],
  );
  const duplicates = useMemo(
    () =>
      findDoctorDuplicates(doctors, {
        microAreaId: selection.microAreaId,
        point,
        fullName: draft.fullName,
        clinicName: joining ? "" : draft.facilityName,
        joinedFacilityId: draft.joinedHospital?.id ?? null,
      }),
    [doctors, selection.microAreaId, point, draft.fullName, draft.facilityName, joining, draft.joinedHospital],
  );

  // Re-locking the pin (or joining another hospital) can push a picked chemist beyond 200 m: drop it so submit stays valid.
  if (point !== null && draft.linkedChemists.length > 0) {
    const kept = pruneSelections(draft.linkedChemists, linkOptions);
    if (kept.length !== draft.linkedChemists.length) setDraft((current) => ({ ...current, linkedChemists: kept }));
  }

  // Locking / re-locking the pin re-measures every picked chemist against the NEW pin at once (not on the next render).
  const changePin = (pin: DoctorDraft["pin"]) =>
    setDraft((current) => {
      const next = { ...current, pin };
      const location = doctorPoint(next);
      if (location === null || current.linkedChemists.length === 0) return next;
      const options = chemistLinkOptions(chemists, { microAreaId: selection.microAreaId, pin: location, query: "", selected: current.linkedChemists });
      return { ...next, linkedChemists: pruneSelections(current.linkedChemists, options) };
    });

  const changeTerritory = (next: TerritorySelection) => {
    setSelection(next);
    if (next.microAreaId === selection.microAreaId) return;
    // Hospitals and chemists belong to one Micro-Area: a borrowed pin or chosen links no longer apply elsewhere.
    setDraft((current) => ({
      ...current,
      joinedHospital: null,
      facilityName: current.joinedHospital ? "" : current.facilityName,
      linkedChemists: [],
    }));
  };

  const discardDraft = () => {
    persistence.discard();
    setDraft(EMPTY_DOCTOR_DRAFT);
    setSelection(EMPTY_SELECTION);
    setErrors({});
  };
  const saveDraft = useSinglePress(async () => {
    await persistence.saveNow();
    toast.show("Draft saved. It will be here when you come back.", "info");
  });

  const submit = useSinglePress(async () => {
    if (entity.isLocked()) return;
    const full = { ...draft, microAreaId: selection.microAreaId };
    const result = validateDoctorDraft(full, entity.clientUuid);
    const location = doctorPoint(full);
    if (!result.ok || location === null) {
      setErrors(result.ok ? { pin: "Lock your live GPS pin while standing at the entrance." } : result.errors);
      return;
    }
    // Hard stop: no chemist beyond 200 m from the pin being submitted may be sent or queued offline.
    const links = isLinkSectionVisible(draft) ? draft.linkedChemists : [];
    if (outOfRangeSelections(links, linkOptions).length > 0) {
      setDraft((current) => ({ ...current, linkedChemists: pruneSelections(current.linkedChemists, linkOptions) }));
      setErrors({ linkedChemists: LINK_OUT_OF_RANGE_FORM_MESSAGE });
      return;
    }
    setErrors({});
    try {
      const outcome = await entity.submit({
        kind: "doctor",
        request: { ...result.request, client_uuid: entity.clientUuid },
        consent: draft.consent,
        preview: buildEntityPreview(tree, selection, location),
      });
      persistence.markSubmitted();
      onSubmitted((approvalCopy?.notice ?? submitNotice)(draft.fullName, outcome));
    } catch (err) {
      setErrors({ form: describeCreateError(err) });
    }
  });

  const pinReady = isDoctorPinReady(draft);
  const linkEmpty =
    selection.microAreaId === null ? "Choose a Micro-Area first." : point === null ? "Lock the GPS pin (or join a hospital) to see distances." : "No active chemists in this Micro-Area yet.";

  return (
    <View style={styles.form}>
      {persistence.restored ? <DraftBanner onDiscard={discardDraft} /> : null}

      <FormSection title="1 · Basic info">
        <TextField
          label="Doctor full name*"
          value={draft.fullName}
          onChangeText={(fullName) => patch({ fullName })}
          placeholder="e.g. Dr. Anita Rao"
          autoCapitalize="words"
          maxLength={120}
          error={errors.fullName}
        />
        <ChipSelect label="Gender" options={GENDER_OPTIONS} value={draft.gender} onChange={(gender) => patch({ gender })} />
        <ChipSelect label="Qualification" options={QUALIFICATION_OPTIONS} value={draft.qualification} onChange={(qualification) => patch({ qualification })} />
        <OptionPickerField
          label="Specialty*"
          placeholder="Select specialty"
          options={SPECIALTY_OPTIONS}
          selectedId={draft.specialty}
          onSelect={(id) => {
            if (isSpecialty(id)) patch({ specialty: id });
          }}
          searchable
          error={errors.specialty}
        />
        <TextField
          label={draft.facilityType === "MAIN_GATE" ? "Hospital name*" : "Clinic / hospital name*"}
          value={draft.facilityName}
          onChangeText={(facilityName) => patch({ facilityName })}
          placeholder="e.g. Rao Heart Clinic"
          autoCapitalize="words"
          maxLength={160}
          editable={!joining}
          error={errors.facilityName}
        />
        {joining ? <Text style={styles.caption}>Taken from the hospital you joined in Section 4.</Text> : null}
        <TextField
          label="Medical registration number"
          value={draft.medicalRegNumber}
          onChangeText={(medicalRegNumber) => patch({ medicalRegNumber })}
          placeholder="Optional, e.g. KMC 123456"
          autoCapitalize="characters"
          maxLength={40}
          error={errors.medicalRegNumber}
        />
      </FormSection>

      <FormSection title="2 · Territory & practice">
        <TerritoryPickerFields
          tree={tree}
          selection={selection}
          onChange={changeTerritory}
          microAreaError={errors.microAreaId}
          missingMicroAreaNote={approvalCopy?.missingMicroAreaNote}
        />
        <SegmentedControl
          label="Dispensing doctor*"
          options={DISPENSING_OPTIONS}
          value={draft.isDispensing === null ? null : draft.isDispensing ? "YES" : "NO"}
          onChange={(choice) => setDraft((current) => setDispensing(current, choice === "YES"))}
          error={errors.isDispensing}
        />
        {draft.isDispensing === true ? (
          <View style={styles.infoNote}>
            <Ionicons name="information-circle-outline" size={18} color={colors.status.info.fg} />
            <Text style={styles.infoText}>{DISPENSING_NOTE}</Text>
          </View>
        ) : null}
        <ChipSelect label="Preferred OPD window" options={OPD_OPTIONS} value={draft.opdWindow} onChange={(opdWindow) => patch({ opdWindow })} />
        <ChipSelect
          label="Clinic Tier"
          options={CLINIC_TIER_OPTIONS}
          value={draft.clinicTier}
          onChange={(clinicTier) => patch({ clinicTier })}
          helper="Optional · Core (A), Medium (B), or Standard (C)"
        />
      </FormSection>

      <FormSection title="3 · Contact details">
        <ContactFields phoneLabel="Mobile number" value={draft} onChange={patch} errors={errors} />
      </FormSection>

      <FormSection title="4 · Location pin">
        <PinModeCards value={draft.facilityType} onChange={(facilityType) => setDraft((current) => setFacilityType(current, facilityType))} error={errors.facilityType} />
        {draft.facilityType === "MAIN_GATE" ? (
          <HospitalJoinPicker
            microAreaId={selection.microAreaId}
            hospitals={hospitals}
            isLoading={hospitalsLoading}
            gateMode={draft.gateMode}
            joined={draft.joinedHospital}
            onModeChange={(gateMode) => setDraft((current) => setGateMode(current, gateMode))}
            onJoin={(hospital) => setDraft((current) => joinHospital(current, hospital))}
            error={errors.joinedHospital}
          />
        ) : null}
        {draft.facilityType !== null && !joining ? (
          <GpsPinField
            hint={
              draft.facilityType === "MAIN_GATE"
                ? "Stand at the hospital's main gate and lock live GPS (20m accuracy or better)."
                : "Stand at the clinic entrance and lock live GPS (20m accuracy or better)."
            }
            pin={draft.pin}
            onPinChange={changePin}
            error={errors.pin}
          />
        ) : null}
        <TextField
          label="Landmark / street address*"
          value={draft.address}
          onChangeText={(address) => patch({ address })}
          placeholder="e.g. 1st floor, above Axis Bank, MG Road"
          maxLength={300}
          error={errors.address}
        />
        <DuplicateAlertCard kind="doctor" hits={duplicates} reviewer={approvalCopy?.reviewer} />
      </FormSection>

      {isLinkSectionVisible(draft) ? (
        <FormSection title="5 · Link nearby chemists">
          <TieredLinkSection
            partner="chemist"
            options={linkOptions}
            query={chemistQuery}
            onQueryChange={setChemistQuery}
            onToggle={(option) => setDraft((current) => ({ ...current, linkedChemists: toggleChemistLink(current.linkedChemists, option) }))}
            onTierChange={(option, tier) => setDraft((current) => ({ ...current, linkedChemists: setChemistLinkTier(current.linkedChemists, option.id, tier) }))}
            emptyMessage={linkEmpty}
            error={errors.linkedChemists}
          />
        </FormSection>
      ) : null}

      <ConsentField who="doctor" value={draft.consent} onChange={(consent) => patch({ consent })} error={errors.consent} />

      {errors.form ? <Banner tone="danger" message={errors.form} /> : null}
      <Text style={styles.note}>
        {pinReady
          ? (approvalCopy?.pendingNote ?? "The doctor is saved as Pending Approval and is not routable until your ASM approves it.")
          : "Submit unlocks once a live GPS pin (20m or better) is locked, or an existing hospital is joined."}
      </Text>
      <Button label="Submit for Approval" onPress={submit} loading={entity.busy} disabled={!pinReady || entity.busy} />
      <Button label="Save Draft" variant="secondary" leadingIcon="bookmark-outline" onPress={saveDraft} disabled={entity.busy} />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md },
  gap: { gap: spacing.xs },
  caption: { ...typography.caption, color: colors.textMuted, marginTop: -spacing.xs },
  infoNote: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    padding: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.status.info.border,
    backgroundColor: colors.status.info.bg,
  },
  infoText: { flex: 1, ...typography.caption, color: colors.status.info.fg },
  note: { ...typography.caption, color: colors.textSecondary },
});
