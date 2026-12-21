import { useCallback, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { SegmentedControl } from "../../../components/segmented-control";
import { TextField } from "../../../components/text-field";
import { useToast } from "../../../components/toast";
import { useSinglePress } from "../../../hooks/use-single-press";
import { colors, spacing, typography } from "../../../theme/tokens";
import { buildEntityPreview, chemistPoint, EMPTY_CHEMIST_DRAFT, validateChemistDraft, type ChemistDraft, type ChemistField, type FieldErrors } from "../add-entity";
import { sanitizeSelection, type RestoredChemistDraft } from "../draft-storage";
import { findChemistDuplicates } from "../duplicate-detection";
import type { DirectoryChemist, DirectoryDoctor } from "../models";
import { CUSTOMER_STATUS_OPTIONS } from "../profile-options";
import { describeCreateError } from "../submit-errors";
import { submitNotice, type ApprovalCopy, type SubmitNotice } from "../submit-entity";
import { EMPTY_SELECTION, type TerritorySelection, type TerritoryTree } from "../territory-picker";
import { doctorLinkOptions, LINK_OUT_OF_RANGE_FORM_MESSAGE, outOfRangeSelections, pruneSelections, setDoctorLinkTier, toggleDoctorLink } from "../tiered-links";
import { draftStore } from "../use-directory-data";
import { useDraftPersistence } from "../use-draft-persistence";
import { ConsentField } from "./consent-field";
import { ContactFields } from "./contact-fields";
import { DraftBanner } from "./draft-banner";
import { DuplicateAlertCard } from "./duplicate-alert-card";
import { FormSection } from "./form-section";
import { GpsPinField } from "./gps-pin-field";
import { TerritoryPickerFields } from "./territory-picker-fields";
import { TieredLinkSection } from "./tiered-link-section";
import { useAddEntitySubmit } from "./use-add-entity-submit";
import { useInitialTerritory } from "./use-initial-territory";

type Props = {
  tree: TerritoryTree;
  doctors: readonly DirectoryDoctor[];
  chemists: readonly DirectoryChemist[];
  onSubmitted: (notice: SubmitNotice) => void;
  /** Overrides the ASM-approval wording; the MR Add Chemist screen never passes it. */
  approvalCopy?: ApprovalCopy;
};

export function AddChemistForm({ tree, doctors, chemists, onSubmitted, approvalCopy }: Props) {
  const [draft, setDraft] = useState<ChemistDraft>(EMPTY_CHEMIST_DRAFT);
  const [selection, setSelection] = useState<TerritorySelection>(EMPTY_SELECTION);
  const [errors, setErrors] = useState<FieldErrors<ChemistField>>({});
  const [doctorQuery, setDoctorQuery] = useState("");
  const toast = useToast();
  const entity = useAddEntitySubmit();
  useInitialTerritory(tree, selection, setSelection);

  const formValue = useMemo(() => ({ draft, selection }), [draft, selection]);
  const restore = useCallback(
    (stored: RestoredChemistDraft) => {
      const areaIds = new Set(tree.areas.map((area) => area.id));
      const microIds = new Set(tree.areas.flatMap((area) => area.microAreas.map((micro) => micro.id)));
      const restoredSelection = sanitizeSelection(stored.selection, areaIds, microIds);
      const sameMicroArea = restoredSelection.microAreaId !== null && restoredSelection.microAreaId === stored.selection.microAreaId;
      setDraft({ ...stored.draft, microAreaId: restoredSelection.microAreaId, linkedDoctors: sameMicroArea ? stored.draft.linkedDoctors : [] });
      setSelection(restoredSelection);
    },
    [tree],
  );
  const persistence = useDraftPersistence({
    value: formValue,
    load: draftStore.loadChemist,
    save: (value) => draftStore.saveChemist(value.draft, value.selection),
    clear: () => draftStore.clear("chemist"),
    onRestore: restore,
  });

  const patch = (change: Partial<ChemistDraft>) => setDraft((current) => ({ ...current, ...change }));

  const point = useMemo(() => chemistPoint({ pin: draft.pin }), [draft.pin]);
  const linkOptions = useMemo(
    () => doctorLinkOptions(doctors, { microAreaId: selection.microAreaId, pin: point, query: doctorQuery, selected: draft.linkedDoctors }),
    [doctors, selection.microAreaId, point, doctorQuery, draft.linkedDoctors],
  );
  const duplicates = useMemo(
    () => findChemistDuplicates(chemists, { microAreaId: selection.microAreaId, point, shopName: draft.name }),
    [chemists, selection.microAreaId, point, draft.name],
  );

  // A re-locked pin can push a picked doctor beyond 200 m: drop it so submit stays valid.
  if (point !== null && draft.linkedDoctors.length > 0) {
    const kept = pruneSelections(draft.linkedDoctors, linkOptions);
    if (kept.length !== draft.linkedDoctors.length) setDraft((current) => ({ ...current, linkedDoctors: kept }));
  }

  // Locking / re-locking the pin re-measures every picked doctor against the NEW pin at once (not on the next render).
  const changePin = (pin: ChemistDraft["pin"]) =>
    setDraft((current) => {
      if (pin === null || current.linkedDoctors.length === 0) return { ...current, pin };
      const options = doctorLinkOptions(doctors, { microAreaId: selection.microAreaId, pin: chemistPoint({ pin }), query: "", selected: current.linkedDoctors });
      return { ...current, pin, linkedDoctors: pruneSelections(current.linkedDoctors, options) };
    });

  const changeTerritory = (next: TerritorySelection) => {
    setSelection(next);
    // Doctors are offered per Micro-Area: links chosen in another one no longer apply.
    if (next.microAreaId !== selection.microAreaId) patch({ linkedDoctors: [] });
  };

  const discardDraft = () => {
    persistence.discard();
    setDraft(EMPTY_CHEMIST_DRAFT);
    setSelection(EMPTY_SELECTION);
    setErrors({});
  };
  const saveDraft = useSinglePress(async () => {
    await persistence.saveNow();
    toast.show("Draft saved. It will be here when you come back.", "info");
  });

  const submit = useSinglePress(async () => {
    if (entity.isLocked()) return;
    const result = validateChemistDraft({ ...draft, microAreaId: selection.microAreaId }, entity.clientUuid);
    if (!result.ok || point === null) {
      setErrors(result.ok ? { pin: "Lock your live GPS pin while standing at the shop entrance." } : result.errors);
      return;
    }
    // Hard stop: no doctor beyond 200 m from the pin being submitted may be sent or queued offline.
    const stale = outOfRangeSelections(draft.linkedDoctors, linkOptions);
    if (stale.length > 0) {
      setDraft((current) => ({ ...current, linkedDoctors: pruneSelections(current.linkedDoctors, linkOptions) }));
      setErrors({ linkedDoctors: LINK_OUT_OF_RANGE_FORM_MESSAGE });
      return;
    }
    setErrors({});
    try {
      const outcome = await entity.submit({
        kind: "chemist",
        request: { ...result.request, client_uuid: entity.clientUuid },
        consent: draft.consent,
        preview: buildEntityPreview(tree, selection, point),
      });
      persistence.markSubmitted();
      onSubmitted((approvalCopy?.notice ?? submitNotice)(draft.name, outcome));
    } catch (err) {
      setErrors({ form: describeCreateError(err) });
    }
  });

  const pinReady = draft.pin !== null;
  const linkEmpty =
    selection.microAreaId === null ? "Choose a Micro-Area first." : point === null ? "Lock the GPS pin to see distances." : "No active non-dispensing doctors in this Micro-Area yet.";

  return (
    <View style={styles.form}>
      {persistence.restored ? <DraftBanner onDiscard={discardDraft} /> : null}

      <FormSection title="1 · Basic identity">
        <TextField
          label="Shop name*"
          value={draft.name}
          onChangeText={(name) => patch({ name })}
          placeholder="e.g. Sri Sai Medicals"
          autoCapitalize="words"
          maxLength={120}
          error={errors.name}
        />
        <TextField
          label="Chemist / owner name*"
          value={draft.ownerName}
          onChangeText={(ownerName) => patch({ ownerName })}
          placeholder="e.g. Ramesh Kumar"
          autoCapitalize="words"
          maxLength={120}
          error={errors.ownerName}
        />
        <SegmentedControl
          label="Chemist status*"
          options={CUSTOMER_STATUS_OPTIONS}
          value={draft.customerStatus}
          onChange={(customerStatus) => patch({ customerStatus })}
          error={errors.customerStatus}
        />
        <TextField
          label="Drug license number"
          value={draft.drugLicenseNumber}
          onChangeText={(drugLicenseNumber) => patch({ drugLicenseNumber })}
          placeholder="Optional, e.g. KA-B21-123456"
          autoCapitalize="characters"
          maxLength={40}
          error={errors.drugLicenseNumber}
        />
      </FormSection>

      <FormSection title="2 · Territory & store">
        <TerritoryPickerFields
          tree={tree}
          selection={selection}
          onChange={changeTerritory}
          microAreaError={errors.microAreaId}
          missingMicroAreaNote={approvalCopy?.missingMicroAreaNote}
        />
      </FormSection>

      <FormSection title="3 · Contact info">
        <ContactFields phoneLabel="Store number" value={draft} onChange={patch} errors={errors} />
      </FormSection>

      <FormSection title="4 · Location pin">
        <GpsPinField hint="Stand at the shop entrance and lock live GPS (20m accuracy or better)." pin={draft.pin} onPinChange={changePin} error={errors.pin} />
        <TextField
          label="Landmark / street address*"
          value={draft.address}
          onChangeText={(address) => patch({ address })}
          placeholder="e.g. Opposite City Hospital, 4th Cross"
          maxLength={300}
          error={errors.address}
        />
        <DuplicateAlertCard kind="chemist" hits={duplicates} reviewer={approvalCopy?.reviewer} />
      </FormSection>

      <FormSection title="5 · Link nearby doctors">
        <TieredLinkSection
          partner="doctor"
          options={linkOptions}
          query={doctorQuery}
          onQueryChange={setDoctorQuery}
          onToggle={(option) => setDraft((current) => ({ ...current, linkedDoctors: toggleDoctorLink(current.linkedDoctors, option) }))}
          onTierChange={(option, tier) => {
            const next = setDoctorLinkTier(draft.linkedDoctors, option, tier);
            if (next.error) toast.show(next.error, "warning");
            else patch({ linkedDoctors: next.selected });
          }}
          emptyMessage={linkEmpty}
          error={errors.linkedDoctors}
        />
      </FormSection>

      <ConsentField who="chemist" value={draft.consent} onChange={(consent) => patch({ consent })} error={errors.consent} />

      {errors.form ? <Banner tone="danger" message={errors.form} /> : null}
      <Text style={styles.note}>
        {pinReady
          ? (approvalCopy?.pendingNote ?? "The chemist is saved as Pending Approval and is not routable until your ASM approves it.")
          : "Submit unlocks once a live GPS pin (20m or better) is locked."}
      </Text>
      <Button label="Submit for Approval" onPress={submit} loading={entity.busy} disabled={!pinReady || entity.busy} />
      <Button label="Save Draft" variant="secondary" leadingIcon="bookmark-outline" onPress={saveDraft} disabled={entity.busy} />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md },
  note: { ...typography.caption, color: colors.textSecondary },
});
