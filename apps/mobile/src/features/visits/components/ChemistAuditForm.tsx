import type { ChemistAuditExecution, LaunchSurveySummary, ProductCatalogItem } from "@dravya/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { ChemistDto } from "../../../api/directory-models";
import { Banner } from "../../../components/banner";
import { TextField } from "../../../components/text-field";
import { database, sessionStore } from "../../../services/runtime";
import { loadDirectorySnapshot } from "../../../storage/directory-cache";
import { loadMorningPrefetch } from "../../../storage/home-cache";
import { getActiveLaunchSurveyForChemist, getCachedProducts } from "../../../storage/visit-bundle-cache";
import { loadOrStartVisitDraft } from "../../../storage/visit-drafts";
import { colors, fontScale, getScreenPadding, radii, spacing, typography } from "../../../theme/tokens";
import { formatIstHourMinute, getCurrentIstDateString } from "../../../utils/ist-date";
import { SniperSubmitPanel } from "../../tracker/components/sniper-submit-panel";
import type { PassedSniperRun } from "../../tracker/submit-visit";
import { formatDistance } from "../../tracker/view-models";
import { catalogBrands } from "../catalog-brands";
import { buildChemistForm, chemistForm, chemistFormFromJson, chemistFormToJson, type ChemistFormState } from "../chemist-form-model";
import { cleanAmount } from "../form-values";
import { useVisitDraftPersistence } from "../use-visit-draft";
import { ShelfStockPicker } from "./ShelfStockPicker";
import {
  CATEGORY_MOVEMENT_OPTIONS,
  COMPETITOR_ISSUE_OPTIONS,
  DRAVYA_ISSUE_OPTIONS,
  SALES_DRIVER_OPTIONS,
  STOCKING_INTEREST_OPTIONS,
  WRITES_DRAVYA_OPTIONS,
} from "./visit-form-options";
import {
  CardDivider,
  ChoiceChips,
  FormLoading,
  MultiChips,
  PrivateNoteField,
  SectionCard,
  StickyFooter,
  TrustHeader,
  VISIT_CANVAS,
  VISIT_SELECTED_BG,
  type VisitSheetChrome,
  YesNo,
} from "./visit-form-ui";

type LinkedDoctor = { id: string; name: string };

type Props = {
  routePlanId: string;
  /** Route-plan target id. `commitVisitResolution` deletes the draft with this same id. */
  entityId: string;
  subjectId: string | null;
  chemistName: string;
  pinId: string;
  arrivedAtMs: number | null;
  watermarkDistanceM: number | null;
  jointVisit: boolean;
  isLinkedChemist: boolean;
  stopDoctors: readonly LinkedDoctor[];
  onCommit: (run: PassedSniperRun, payload: ChemistAuditExecution) => Promise<void>;
  onBusyChange: (busy: boolean) => void;
  onChromeChange?: (chrome: VisitSheetChrome) => void;
  onDone: () => void;
};

function titledDoctor(name: string): string {
  const trimmed = name.trim() || "this doctor";
  return /^dr\.?\s/i.test(trimmed) ? trimmed : `Dr. ${trimmed}`;
}

function linksFromChemist(chemist: ChemistDto): LinkedDoctor[] {
  const active = chemist.linked_doctors.filter((link) => link.status === "ACTIVE");
  if (active.length > 0) return active.map((link) => ({ id: link.doctor.id, name: link.doctor.full_name?.trim() || "Doctor" }));
  if (chemist.linked_doctor?.id) return [{ id: chemist.linked_doctor.id, name: chemist.linked_doctor.full_name?.trim() || "Doctor" }];
  return [];
}

export function ChemistAuditForm({
  routePlanId,
  entityId,
  subjectId,
  chemistName,
  pinId,
  arrivedAtMs,
  watermarkDistanceM,
  jointVisit,
  isLinkedChemist,
  stopDoctors,
  onCommit,
  onBusyChange,
  onChromeChange,
  onDone,
}: Props) {
  const { width } = useWindowDimensions();
  const gutter = getScreenPadding(width);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const chromeListener = useRef(onChromeChange);
  const [state, setState] = useState<ChemistFormState>(chemistForm);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const [products, setProducts] = useState<ProductCatalogItem[]>([]);
  const [links, setLinks] = useState<LinkedDoctor[]>([]);
  const [survey, setSurvey] = useState<LaunchSurveySummary | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const pending = useRef<ChemistAuditExecution | null>(null);
  const stopKey = stopDoctors.map((doctor) => `${doctor.id}\u0000${doctor.name}`).join("\u0001");
  const stopRef = useRef(stopDoctors);

  useEffect(() => {
    chromeListener.current = onChromeChange;
  });

  useEffect(() => {
    stopRef.current = stopDoctors;
  }, [stopDoctors]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const db = await database.get();
        const nowIso = new Date().toISOString();
        const userId = sessionStore.getState().authUser?.id ?? null;
        const [draft, catalog, directory] = await Promise.all([
          loadOrStartVisitDraft(db, { routePlanId, entityId, entityType: "CHEMIST", nowIso }),
          getCachedProducts(db),
          userId ? loadDirectorySnapshot(db, userId) : Promise.resolve(null),
        ]);
        const fallbackDoctors = [...stopRef.current];
        const chemist = directory?.chemists.find((row) => row.id === subjectId) ?? null;
        const nextLinks = chemist ? linksFromChemist(chemist) : isLinkedChemist ? fallbackDoctors : [];
        let nextSurvey: LaunchSurveySummary | null = null;
        if (subjectId) {
          const directoryAreaId = chemist?.territory.area?.id ?? null;
          if (directoryAreaId) {
            nextSurvey = await getActiveLaunchSurveyForChemist(db, subjectId, directoryAreaId);
          } else if (!chemist && userId) {
            const prefetch = await loadMorningPrefetch(db, userId, getCurrentIstDateString());
            for (const area of prefetch?.payload.territory?.areas ?? []) {
              nextSurvey = await getActiveLaunchSurveyForChemist(db, subjectId, area.id);
              if (nextSurvey) break;
            }
          }
        }
        if (cancelled) return;
        let restored = chemistFormFromJson(draft.draftJson);
        if (!nextSurvey || restored.surveyId !== nextSurvey.id) {
          restored = {
            ...restored,
            surveyId: nextSurvey?.id ?? null,
            categoryMovement: null,
            leadingChoice: null,
            leadingOther: "",
            salesDriver: null,
            stockingInterest: null,
          };
        }
        setOpenedAt(draft.formOpenedAt);
        setProducts(catalog);
        setLinks(nextLinks);
        setSurvey(nextSurvey);
        setState(restored);
        setReady(true);
      } catch {
        if (!cancelled) setLoadError("Couldn't open this check. Close it and open it again.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [routePlanId, entityId, subjectId, isLinkedChemist, stopKey]);

  useEffect(() => {
    chromeListener.current?.({
      subtitle: ready && survey ? "Core Chemist Audit · Launch Survey" : "Core Chemist Audit",
      progress: ready ? 1 : null,
      onBack: null,
    });
  }, [ready, survey]);

  useVisitDraftPersistence(routePlanId, entityId, ready, ready ? chemistFormToJson(state) : null);
  const brands = useMemo(() => catalogBrands(products), [products]);
  const brandOptions = [...brands.map((brand) => ({ value: brand, label: brand })), { value: "OTHER", label: "Other" }];
  const competitorName =
    state.competitorChoice === "OTHER" ? state.competitorOther.trim() || "this brand" : (state.competitorChoice ?? "this brand");
  const patch = (partial: Partial<ChemistFormState>) => setState((current) => ({ ...current, ...partial }));
  const watermarkPart = watermarkDistanceM !== null ? `Watermark ${formatDistance(watermarkDistanceM)} · ` : "";
  const verified = `✓ Arrived ${formatIstHourMinute(arrivedAtMs)} · ${watermarkPart}Counter Verified · ${
    jointVisit ? "Joint Visit" : "Solo Visit"
  }`;
  const linkedLine = links.length > 0 ? `Linked to: ${links.map((doctor) => doctor.name).join(", ")}` : "Independent Chemist";

  const beforePing = () => {
    if (!openedAt) return false;
    const built = buildChemistForm(state, {
      linkedDoctorIds: links.map((doctor) => doctor.id),
      surveyId: survey?.id ?? null,
      formOpenedAt: openedAt,
      formSubmittedAt: new Date().toISOString(),
    });
    if (!built.ok) {
      setErrors(built.errors);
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
        <TrustHeader icon="storefront-outline" name={chemistName} detail={ready ? linkedLine : null} pill={null} verified={verified} />
        {loadError ? <Banner tone="danger" message={loadError} /> : null}
        {!ready && !loadError ? <FormLoading message="Opening your saved check…" /> : null}
        {ready ? (
          <>
            {Object.keys(errors).length > 0 ? <Banner tone="danger" message="Complete the fields marked below." /> : null}

            {links.length > 0 ? (
              <SectionCard title="1. Linked Doctor Prescription Check *">
                {links.map((doctor, index) => (
                  <View key={doctor.id} style={styles.doctorBlock}>
                    {index > 0 ? <CardDivider /> : null}
                    <ChoiceChips
                      label={`Does ${titledDoctor(doctor.name)} write Dravya?`}
                      layout="grid2"
                      options={WRITES_DRAVYA_OPTIONS}
                      value={state.rcpa[doctor.id] ?? null}
                      onChange={(writesDravya) => {
                        if (writesDravya) patch({ rcpa: { ...state.rcpa, [doctor.id]: writesDravya } });
                      }}
                      error={errors[`rcpa.${doctor.id}`] ?? null}
                    />
                  </View>
                ))}
              </SectionCard>
            ) : null}

            <SectionCard title="2. Top Competitor Brand Moving *">
              <ChoiceChips
                label=""
                options={brandOptions}
                value={state.competitorChoice}
                onChange={(competitorChoice) => {
                  if (competitorChoice) patch({ competitorChoice });
                }}
                error={state.competitorChoice === "OTHER" ? null : (errors.topCompetitorBrand ?? null)}
              />
              {state.competitorChoice === "OTHER" ? (
                <TextField
                  label="Other brand *"
                  value={state.competitorOther}
                  onChangeText={(competitorOther) => patch({ competitorOther })}
                  placeholder="Brand name"
                  error={errors.topCompetitorBrand ?? null}
                />
              ) : null}
              {state.competitorChoice ? (
                <>
                  <CardDivider />
                  <ChoiceChips
                    label={`Any issue with ${competitorName}?`}
                    layout="grid2"
                    options={COMPETITOR_ISSUE_OPTIONS}
                    value={state.competitorIssue}
                    onChange={(competitorIssue) => {
                      if (competitorIssue) patch({ competitorIssue });
                    }}
                    error={errors.competitorIssue ?? null}
                  />
                </>
              ) : null}
            </SectionCard>

            <SectionCard title="3. Dravya Stock on Shelf *">
              <ShelfStockPicker
                products={products}
                rows={state.shelf}
                onChange={(shelf) => patch({ shelf })}
                error={errors.shelfStocks ?? null}
              />
              <CardDivider />
              <ChoiceChips
                label="Any issue with Dravya at this counter?"
                options={DRAVYA_ISSUE_OPTIONS}
                value={state.dravyaIssue}
                onChange={(dravyaIssue) => {
                  if (dravyaIssue) patch({ dravyaIssue });
                }}
                error={errors.dravyaCounterIssue ?? null}
              />
            </SectionCard>

            <SectionCard title="4. Personal Order Booking">
              <YesNo
                label="Personal Order Booking at Counter Today? (Optional)"
                value={state.pobChoice}
                onChange={(pobChoice) => patch({ pobChoice })}
              />
              {state.pobChoice === "YES" ? (
                <>
                  <TextField
                    label="Amount (₹)"
                    value={state.pobAmount}
                    onChangeText={(pobAmount) => patch({ pobAmount: cleanAmount(pobAmount) })}
                    keyboardType="decimal-pad"
                    placeholder="Optional"
                    error={errors.pobAmount ?? null}
                  />
                  {links.length > 0 ? (
                    <MultiChips
                      label="Which doctor(s) drove this order?"
                      options={links.map((doctor) => ({ value: doctor.id, label: doctor.name }))}
                      values={state.pobDoctorIds}
                      onChange={(pobDoctorIds) => patch({ pobDoctorIds })}
                    />
                  ) : null}
                </>
              ) : null}
            </SectionCard>

            {survey ? (
              <View style={styles.survey}>
                <View style={styles.surveyHeader}>
                  <View style={styles.surveyBadge}>
                    <Text style={styles.surveyBadgeText} maxFontSizeMultiplier={fontScale.header}>
                      PART 2 · LIVE LAUNCH SURVEY
                    </Text>
                  </View>
                  <Text style={styles.surveyTitle}>
                    {survey.productName} ({survey.categoryName})
                  </Text>
                </View>
                <ChoiceChips
                  label="Category movement *"
                  layout="grid2"
                  options={CATEGORY_MOVEMENT_OPTIONS}
                  value={state.categoryMovement}
                  onChange={(categoryMovement) => {
                    if (categoryMovement) patch({ categoryMovement });
                  }}
                  error={errors.categoryMovement ?? null}
                />
                <ChoiceChips
                  label="Leading brand selling in this category *"
                  options={brandOptions}
                  value={state.leadingChoice}
                  onChange={(leadingChoice) => {
                    if (leadingChoice) patch({ leadingChoice });
                  }}
                  error={state.leadingChoice === "OTHER" ? null : (errors.leadingBrand ?? null)}
                />
                {state.leadingChoice === "OTHER" ? (
                  <TextField
                    label="Other brand *"
                    value={state.leadingOther}
                    onChangeText={(leadingOther) => patch({ leadingOther })}
                    placeholder="Brand name"
                    error={errors.leadingBrand ?? null}
                  />
                ) : null}
                <ChoiceChips
                  label="What drives sales here? *"
                  layout="row"
                  options={SALES_DRIVER_OPTIONS}
                  value={state.salesDriver}
                  onChange={(salesDriver) => {
                    if (salesDriver) patch({ salesDriver });
                  }}
                  error={errors.salesDriver ?? null}
                />
                <ChoiceChips
                  label={`Willing to stock ${survey.productName}? *`}
                  layout="grid2"
                  options={STOCKING_INTEREST_OPTIONS}
                  value={state.stockingInterest}
                  onChange={(stockingInterest) => {
                    if (stockingInterest) patch({ stockingInterest });
                  }}
                  error={errors.stockingInterest ?? null}
                />
              </View>
            ) : null}

            <SectionCard>
              <PrivateNoteField
                value={state.privateNote}
                onChange={(privateNote) => patch({ privateNote })}
                error={errors.privateNote ?? null}
              />
            </SectionCard>
          </>
        ) : null}
      </ScrollView>

      {ready ? (
        <StickyFooter>
          <SniperSubmitPanel
            pinId={pinId}
            entityId={entityId}
            purpose="VISIT"
            submitLabel="Confirm & Submit Check"
            beforePing={beforePing}
            onPassed={async (run) => {
              const payload = pending.current;
              if (!payload) throw new Error("Chemist check was not validated");
              await onCommit(run, payload);
            }}
            onBusyChange={(next) => {
              setBusy(next);
              onBusyChange(next);
            }}
            onDone={onDone}
          />
        </StickyFooter>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flexShrink: 1, backgroundColor: VISIT_CANVAS },
  scroll: { flexGrow: 0, flexShrink: 1, backgroundColor: VISIT_CANVAS },
  scrollContent: { gap: 12, paddingTop: spacing.sm, paddingBottom: spacing.md },
  doctorBlock: { gap: 12 },
  survey: {
    gap: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: colors.field.primary,
    backgroundColor: VISIT_SELECTED_BG,
  },
  surveyHeader: { gap: 6 },
  surveyBadge: {
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.field.primary,
  },
  surveyBadgeText: {
    ...typography.micro,
    color: colors.field.onPrimary,
    letterSpacing: 0.5,
  },
  surveyTitle: { ...typography.cardTitle, color: colors.field.primary },
});
