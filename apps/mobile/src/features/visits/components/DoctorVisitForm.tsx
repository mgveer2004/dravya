import {
  PRODUCTS_DETAILED_MAX,
  PROFILING_VISIT_STAGE_MAX,
  type DoctorBundleMetadata,
  type DoctorVisitExecution,
  type ProductCatalogItem,
} from "@dravya/shared";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, type ScrollViewInstance, StyleSheet, useWindowDimensions, View } from "react-native";
import { Banner } from "../../../components/banner";
import { Button } from "../../../components/button";
import { TextField } from "../../../components/text-field";
import { database } from "../../../services/runtime";
import { getCachedProducts, getDoctorExecutionMeta } from "../../../storage/visit-bundle-cache";
import { loadOrStartVisitDraft } from "../../../storage/visit-drafts";
import { getScreenPadding, spacing } from "../../../theme/tokens";
import { formatIstHourMinute } from "../../../utils/ist-date";
import { SniperSubmitPanel } from "../../tracker/components/sniper-submit-panel";
import type { PassedSniperRun } from "../../tracker/submit-visit";
import { formatDistance } from "../../tracker/view-models";
import { catalogBrands } from "../catalog-brands";
import {
  buildDoctorForm,
  doctorCoreErrors,
  doctorForm,
  doctorFormFromJson,
  doctorFormToJson,
  type DoctorFormState,
} from "../doctor-form-model";
import { resolveDoctorNextVisitStage } from "../execution-engine";
import { cleanAmount } from "../form-values";
import { useVisitDraftPersistence } from "../use-visit-draft";
import { DoctorStageQuestions } from "./DoctorStageQuestions";
import { ProductMultiSelectField } from "./ProductPickerModal";
import { SampleRows } from "./SampleRows";
import { ShelfStockPicker } from "./ShelfStockPicker";
import { EVIDENCE_OPTIONS, NEXT_STEP_OPTIONS, TIME_SPENT_OPTIONS } from "./visit-form-options";
import {
  CardDivider,
  ChoiceChips,
  EvidenceLadderList,
  FormLoading,
  PrivateNoteField,
  SectionCard,
  StickyFooter,
  TrustHeader,
  VISIT_CANVAS,
  type VisitSheetChrome,
  YesNo,
} from "./visit-form-ui";

const EMPTY_META: DoctorBundleMetadata = { completedVisitStage: 0, isDispensingDoctor: false, hasWhatsappNumber: false };

type Props = {
  routePlanId: string;
  /** Route-plan target id. `commitVisitResolution` deletes the draft with this same id. */
  entityId: string;
  /** doctors.id for the morning-bundle metadata. Null on a tracker row saved before subject ids existed. */
  subjectId: string | null;
  doctorName: string;
  clinicName: string | null;
  arrivedAtMs: number | null;
  watermarkDistanceM: number | null;
  jointVisit: boolean;
  pinId: string;
  onCommit: (run: PassedSniperRun, payload: DoctorVisitExecution) => Promise<void>;
  onBusyChange: (busy: boolean) => void;
  onChromeChange?: (chrome: VisitSheetChrome) => void;
  onDone: () => void;
};

export const DoctorVisitForm = memo(function DoctorVisitForm({
  routePlanId,
  entityId,
  subjectId,
  doctorName,
  clinicName,
  arrivedAtMs,
  watermarkDistanceM,
  jointVisit,
  pinId,
  onCommit,
  onBusyChange,
  onChromeChange,
  onDone,
}: Props) {
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const chromeListener = useRef(onChromeChange);
  const [state, setState] = useState<DoctorFormState>(doctorForm);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const [products, setProducts] = useState<ProductCatalogItem[]>([]);
  const [meta, setMeta] = useState<DoctorBundleMetadata>(EMPTY_META);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const pending = useRef<DoctorVisitExecution | null>(null);

  useEffect(() => {
    chromeListener.current = onChromeChange;
  });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const db = await database.get();
        const nowIso = new Date().toISOString();
        const [draft, catalog, doctorMeta] = await Promise.all([
          loadOrStartVisitDraft(db, { routePlanId, entityId, entityType: "DOCTOR", nowIso }),
          getCachedProducts(db),
          subjectId ? getDoctorExecutionMeta(db, subjectId) : Promise.resolve(null),
        ]);
        if (cancelled) return;
        const nextMeta = doctorMeta ?? EMPTY_META;
        const restored = doctorFormFromJson(draft.draftJson);
        const stage = resolveDoctorNextVisitStage(nextMeta.completedVisitStage);
        setOpenedAt(draft.formOpenedAt);
        setProducts(catalog);
        setMeta(nextMeta);
        setState(stage > PROFILING_VISIT_STAGE_MAX ? { ...restored, step: 1 } : restored);
        setReady(true);
      } catch {
        if (!cancelled) setLoadError("Couldn't open this visit form. Close it and open it again.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [routePlanId, entityId, subjectId]);

  const visitStage = resolveDoctorNextVisitStage(meta.completedVisitStage);
  const profiling = visitStage <= PROFILING_VISIT_STAGE_MAX;
  const step = profiling ? state.step : 1;
  const draftJson = useMemo(() => (ready ? doctorFormToJson({ ...state, step }) : null), [ready, state, step]);
  useVisitDraftPersistence(routePlanId, entityId, ready, draftJson);
  const brands = useMemo(() => catalogBrands(products), [products]);

  const patch = useCallback((partial: Partial<DoctorFormState>) => setState((current) => ({ ...current, ...partial })), []);
  const on = useMemo(
    () => ({
      timeSpent: (timeSpent: DoctorFormState["timeSpent"]) => {
        if (timeSpent) patch({ timeSpent });
      },
      evidenceLadder: (evidenceLadder: number) => patch({ evidenceLadder }),
      productsDetailedIds: (productsDetailedIds: string[]) => patch({ productsDetailedIds }),
      samplesChoice: (samplesChoice: DoctorFormState["samplesChoice"]) => patch({ samplesChoice }),
      samples: (samples: DoctorFormState["samples"]) => patch({ samples }),
      nextStepAgreed: (nextStepAgreed: DoctorFormState["nextStepAgreed"]) => {
        if (nextStepAgreed) patch({ nextStepAgreed });
      },
      clinicStock: (clinicStock: DoctorFormState["clinicStock"]) => patch({ clinicStock }),
      pobChoice: (pobChoice: DoctorFormState["pobChoice"]) => patch({ pobChoice }),
      pobAmount: (pobAmount: string) => patch({ pobAmount: cleanAmount(pobAmount) }),
      answer: (code: string, next: DoctorFormState["answers"][string]) =>
        setState((current) => ({ ...current, answers: { ...current.answers, [code]: next } })),
      visit9Choice: (visit9Choice: DoctorFormState["visit9Choice"]) => patch({ visit9Choice }),
      visit9Reason: (visit9Reason: string) => patch({ visit9Reason }),
      privateNote: (privateNote: string) => patch({ privateNote }),
    }),
    [patch],
  );

  useEffect(() => {
    if (!ready) {
      chromeListener.current?.({ subtitle: null, progress: null, onBack: null });
      return;
    }
    if (profiling && step === 2) {
      chromeListener.current?.({
        subtitle: `Step 2 of 2 · Visit ${visitStage} of 9`,
        progress: 1,
        onBack: () => setState((current) => ({ ...current, step: 1 })),
      });
      return;
    }
    if (profiling) {
      chromeListener.current?.({
        subtitle: "Step 1 of 2 · Core Visit Log",
        progress: 0.5,
        onBack: null,
      });
      return;
    }
    chromeListener.current?.({
      subtitle: "Visit 10+ · Core Visit Log",
      progress: 1,
      onBack: null,
    });
  }, [ready, profiling, step, visitStage]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [step]);

  const finalStep = !profiling || step === 2;
  const watermarkPart = watermarkDistanceM !== null ? `Watermark ${formatDistance(watermarkDistanceM)}` : "Doorstep Verified";
  const verified = `✓ Arrived ${formatIstHourMinute(arrivedAtMs)} · ${watermarkPart} · ${
    jointVisit ? "Joint Visit with Area Sales Manager" : "Solo Visit"
  }`;
  const productHelper =
    state.evidenceLadder === 0 ? "Optional when the visit was cut short or refused" : undefined;

  const beforePing = () => {
    if (!openedAt) return false;
    const built = buildDoctorForm(state, {
      visitStage,
      isDispensingDoctor: meta.isDispensingDoctor,
      formOpenedAt: openedAt,
      formSubmittedAt: new Date().toISOString(),
    });
    if (!built.ok) {
      setErrors(built.errors);
      setState((current) => ({ ...current, step: built.step }));
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      pending.current = null;
      return false;
    }
    setErrors({});
    pending.current = built.payload;
    return true;
  };

  return (
    <View style={styles.root} pointerEvents={busy ? "none" : "auto"}>
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingHorizontal: gutter }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
      >
        <TrustHeader
          icon="medkit-outline"
          name={doctorName}
          detail={clinicName}
          pill={ready ? (profiling ? `Visit ${visitStage} of 9` : "Visit 10+ · Post-Handover") : null}
          verified={verified}
        />
        {loadError ? <Banner tone="danger" message={loadError} /> : null}
        {!ready && !loadError ? <FormLoading message="Opening your saved visit…" /> : null}
        {ready ? (
          <>
            {Object.keys(errors).length > 0 ? <Banner tone="danger" message="Complete the fields marked below." /> : null}
            {step === 1 ? (
              <>
                <SectionCard title="Time Spent & Doctor Action">
                  <ChoiceChips
                    label="Time Spent With Doctor *"
                    layout="row"
                    options={TIME_SPENT_OPTIONS}
                    value={state.timeSpent}
                    onChange={on.timeSpent}
                    error={errors.timeSpent ?? null}
                  />
                  <CardDivider />
                  <EvidenceLadderList
                    label="Highest Doctor Action (Evidence Ladder 0–4) *"
                    options={EVIDENCE_OPTIONS}
                    value={state.evidenceLadder}
                    onChange={on.evidenceLadder}
                    error={errors.evidenceLadder ?? null}
                  />
                </SectionCard>

                <SectionCard title="Products Detailed & Samples">
                  <ProductMultiSelectField
                    label="Products Detailed (Max 3) *"
                    products={products}
                    selectedIds={state.productsDetailedIds}
                    max={PRODUCTS_DETAILED_MAX}
                    onChange={on.productsDetailedIds}
                    helper={productHelper}
                    error={errors.productsDetailedIds ?? null}
                  />
                  <CardDivider />
                  <YesNo
                    label="Samples Given? *"
                    value={state.samplesChoice}
                    onChange={on.samplesChoice}
                    error={state.samplesChoice === "YES" ? null : (errors.samplesGiven ?? null)}
                  />
                  {state.samplesChoice === "YES" ? (
                    <SampleRows
                      products={products}
                      rows={state.samples}
                      onChange={on.samples}
                      error={errors.samplesGiven ?? null}
                    />
                  ) : null}
                </SectionCard>

                <SectionCard title="Next Step Agreed *">
                  <ChoiceChips
                    label=""
                    options={NEXT_STEP_OPTIONS}
                    value={state.nextStepAgreed}
                    onChange={on.nextStepAgreed}
                    error={errors.nextStepAgreed ?? null}
                  />
                </SectionCard>

                {meta.isDispensingDoctor ? (
                  <SectionCard title="Clinic Stock & Personal Order Booking">
                    <ShelfStockPicker
                      products={products}
                      rows={state.clinicStock}
                      onChange={on.clinicStock}
                      error={errors.dispensingClinicStock ?? null}
                    />
                    <CardDivider />
                    <YesNo
                      label="Personal Order Booking Today? *"
                      value={state.pobChoice}
                      onChange={on.pobChoice}
                      error={state.pobChoice === "YES" ? null : (errors.dispensingPobAmountInr ?? null)}
                    />
                    {state.pobChoice === "YES" ? (
                      <TextField
                        label="Amount (₹)"
                        value={state.pobAmount}
                        onChangeText={on.pobAmount}
                        keyboardType="decimal-pad"
                        placeholder="Optional"
                        error={errors.dispensingPobAmountInr ?? null}
                      />
                    ) : null}
                  </SectionCard>
                ) : null}
              </>
            ) : (
              <DoctorStageQuestions
                visitStage={visitStage}
                brands={brands}
                answers={state.answers}
                onAnswer={on.answer}
                hasWhatsappNumber={meta.hasWhatsappNumber}
                visit9Choice={state.visit9Choice}
                visit9Reason={state.visit9Reason}
                onVisit9Choice={on.visit9Choice}
                onVisit9Reason={on.visit9Reason}
                errors={errors}
              />
            )}

            {finalStep ? (
              <SectionCard>
                <PrivateNoteField
                  value={state.privateNote}
                  onChange={on.privateNote}
                  error={errors.privateNote ?? null}
                />
              </SectionCard>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      {ready ? (
        <StickyFooter>
          {finalStep ? (
            <SniperSubmitPanel
              pinId={pinId}
              entityId={entityId}
              purpose="VISIT"
              submitLabel="Confirm & Submit Visit"
              beforePing={beforePing}
              onPassed={async (run) => {
                const payload = pending.current;
                if (!payload) throw new Error("Visit form was not validated");
                await onCommit(run, payload);
              }}
              onBusyChange={(next) => {
                setBusy(next);
                onBusyChange(next);
              }}
              onDone={onDone}
            />
          ) : (
            <Button
              label="Continue to Questions"
              variant="field"
              trailingIcon="arrow-forward"
              onPress={() => {
                const nextErrors = doctorCoreErrors(state, meta.isDispensingDoctor);
                setErrors(nextErrors);
                if (Object.keys(nextErrors).length === 0) {
                  patch({ step: 2 });
                } else {
                  scrollRef.current?.scrollTo({ y: 0, animated: true });
                }
              }}
            />
          )}
        </StickyFooter>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  root: { flexShrink: 1, backgroundColor: VISIT_CANVAS },
  scroll: { flexGrow: 0, flexShrink: 1, backgroundColor: VISIT_CANVAS },
  scrollContent: { gap: 12, paddingTop: spacing.sm, paddingBottom: spacing.md },
});
