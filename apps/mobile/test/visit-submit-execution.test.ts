import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getQuestionsForStage, NOT_OBSERVED_OPTION_CODE, type DoctorVisitExecution, type Question } from "@dravya/shared";
import type { RouteTarget } from "../src/api/read-models";
import { buildSyncBatchBody } from "../src/api/sync-batch";
import { DEFAULT_TRACKER_CONFIG } from "../src/features/tracker/config";
import { runSniperPingForEntity } from "../src/features/tracker/sniper-runner";
import { commitVisitResolution, VisitExecutionInputError } from "../src/features/tracker/submit-visit";
import {
  buildValidatedChemistPayload,
  buildValidatedDidNotMeetPayload,
  buildValidatedDoctorPayload,
  type ChemistAuditDraft,
  type DoctorVisitDraft,
} from "../src/features/visits/execution-engine";
import { peekOutboxBatch, toSyncItem } from "../src/storage/outbox";
import { getActiveLaunchSurveyForChemist, getDoctorExecutionMeta, saveVisitBundle } from "../src/storage/visit-bundle-cache";
import { loadOrStartVisitDraft, saveVisitDraft } from "../src/storage/visit-drafts";
import type { SqlDatabase } from "../src/storage/sql";
import { plan, stop } from "./support/home-fixtures";
import { createRuntimeHarness } from "./support/tracker-hardware";
import { BASE, chemistAt, doctorAt, north } from "./support/tracker-fixtures";

const DWELL = DEFAULT_TRACKER_CONFIG.doorstepDwellSec;
const PRODUCT_ID = "00000000-0000-4000-8000-000000000401";
const SURVEY_ID = "00000000-0000-4000-8000-000000000402";
const AREA_ID = "00000000-0000-4000-8000-000000000403";
const OPENED = "2026-12-14T04:00:00.000Z";
const SUBMITTED = "2026-12-14T04:03:00.000Z";
const NOW = new Date("2026-12-14T06:00:00.000Z");

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const plainOption = (question: Question) =>
  question.options.find((option) => option.code !== NOT_OBSERVED_OPTION_CODE && option.code !== "OTHER" && !option.allowsOtherText && !option.capturesWhatsapp);

function stageAnswers(stage: number) {
  return getQuestionsForStage(stage).map((question) => {
    const option = plainOption(question);
    if (!option) throw new Error(question.code);
    return { questionCode: question.code, optionCode: option.code, sourceTag: "SAW_MYSELF" as const };
  });
}

function doctorForm(stage: number, overrides: Partial<DoctorVisitDraft> = {}): DoctorVisitExecution {
  const built = buildValidatedDoctorPayload(
    {
      visitStage: stage,
      timeSpent: "THREE_TO_FIVE_MIN",
      evidenceLadder: 2,
      productsDetailedIds: [PRODUCT_ID],
      samplesGiven: [],
      nextStepAgreed: "FOLLOW_UP_VISIT",
      answers: stage === 10 ? [] : stageAnswers(stage),
      formOpenedAt: OPENED,
      ...overrides,
    },
    { isDispensingDoctor: false, formSubmittedAt: SUBMITTED },
  );
  if (!built.ok) throw new Error(built.errors.map((error) => `${error.path}: ${error.message}`).join("; "));
  return built.payload;
}

function chemistForm(overrides: Partial<ChemistAuditDraft> = {}) {
  const built = buildValidatedChemistPayload(
    {
      linkedDoctorRcpa: [],
      topCompetitorBrand: "Dolo 650",
      competitorIssue: "NONE",
      shelfStocks: [{ productId: PRODUCT_ID, status: "IN_STOCK", shelfUnits: 2 }],
      dravyaCounterIssue: "NONE",
      pobAmountInr: 450,
      formOpenedAt: OPENED,
      ...overrides,
    },
    { formSubmittedAt: SUBMITTED },
  );
  if (!built.ok) throw new Error(built.errors.map((error) => error.message).join("; "));
  return built.payload;
}

function requireId(id: string | null): string {
  if (!id) throw new Error("missing subject id");
  return id;
}

async function checkedIn(entity: RouteTarget) {
  const routePlan = plan([stop(1, [entity])]);
  const h = await createRuntimeHarness({ online: false });
  cleanups.push(async () => {
    h.runtime.shutdown();
  });
  if (entity.latitude === null || entity.longitude === null) throw new Error("stop has no coordinates");
  const point = { lat: entity.latitude, lng: entity.longitude };
  await h.runtime.startRoute(routePlan);
  await h.runtime.handleLocationPing(h.clock.fix(north(10, point)));
  h.clock.advance(DWELL);
  await h.runtime.handleClockTick();
  const subjectId = requireId(entity.doctor_id ?? entity.chemist_id);
  const pinId = entity.target_type === "CHEMIST" ? `CHEMIST:${subjectId}` : `FRONT_DOOR:${subjectId}`;
  h.location.immediateFix = h.clock.fix(north(12, point), { accuracyM: 6 });
  const run = await runSniperPingForEntity(h.runtime, pinId, entity.id);
  if (!run.evaluation.allowed) throw new Error(run.evaluation.reason);
  return { h, routePlan, subjectId, run: { evaluation: run.evaluation, fix: run.fix } };
}

async function seedDoctor(db: SqlDatabase, doctorId: string, stage: number) {
  await db.runAsync(
    `INSERT INTO doctor_execution_meta (doctor_id, completed_visit_stage, is_dispensing_doctor, has_whatsapp_number) VALUES (?, ?, 1, 0)`,
    [doctorId, stage],
  );
}

async function visitRows(db: SqlDatabase) {
  const rows = await peekOutboxBatch(db);
  return rows.filter((row) => row.event_type === "VISIT_SUBMISSION").map((row) => ({
    raw: JSON.parse(row.payload_json) as Record<string, unknown>,
    item: toSyncItem(row),
  }));
}

async function draftCount(db: SqlDatabase, routePlanId: string, entityId: string) {
  const row = await db.getFirstAsync<{ n: number }>(
    "SELECT COUNT(*) AS n FROM visit_form_drafts WHERE route_plan_id = ? AND entity_id = ?",
    [routePlanId, entityId],
  );
  return row?.n ?? 0;
}

describe("atomic visit execution commit", () => {
  it("enqueues doctorVisitExecution, deletes the draft, and advances the local stage only forward", async () => {
    const doctor = doctorAt(BASE);
    const { h, routePlan, subjectId, run } = await checkedIn(doctor);
    await seedDoctor(h.db, subjectId, 0);
    const started = await loadOrStartVisitDraft(h.db, {
      routePlanId: routePlan.id,
      entityId: doctor.id,
      entityType: "DOCTOR",
      nowIso: OPENED,
    });
    await saveVisitDraft(h.db, { routePlanId: routePlan.id, entityId: doctor.id, draftJson: '{"dirty":true}', nowIso: SUBMITTED });
    assert.equal(started.formOpenedAt, OPENED);

    await commitVisitResolution(h.runtime, h.clock.clock, {
      entityId: doctor.id,
      outcome: run.evaluation.mode,
      run,
      doctorVisitExecution: doctorForm(1),
    });

    assert.equal(await draftCount(h.db, routePlan.id, doctor.id), 0);
    const meta = await getDoctorExecutionMeta(h.db, subjectId);
    assert.equal(meta?.completedVisitStage, 1);
    assert.equal(meta?.isDispensingDoctor, true);

    const [row] = await visitRows(h.db);
    assert.ok(row);
    assert.equal((row.raw.doctorVisitExecution as { visitStage: number }).visitStage, 1);
    assert.equal(row.raw.chemistAuditExecution, undefined);
    const sent = buildSyncBatchBody([row.item]);
    const payload = sent.items[0]?.payload as { doctorVisitExecution?: { visitStage: number } };
    assert.equal(payload.doctorVisitExecution?.visitStage, 1);

    const later = doctorAt(north(800));
    const second = await checkedIn(later);
    await seedDoctor(second.h.db, second.subjectId, 4);
    await commitVisitResolution(second.h.runtime, second.h.clock.clock, {
      entityId: later.id,
      outcome: second.run.evaluation.mode,
      run: second.run,
      doctorVisitExecution: doctorForm(3),
    });
    assert.equal((await getDoctorExecutionMeta(second.h.db, second.subjectId))?.completedVisitStage, 4);
  });

  it("does not advance the stage on Did Not Meet, and still drops the draft", async () => {
    const doctor = doctorAt(BASE);
    const { h, routePlan, subjectId, run } = await checkedIn(doctor);
    await seedDoctor(h.db, subjectId, 4);
    await loadOrStartVisitDraft(h.db, { routePlanId: routePlan.id, entityId: doctor.id, entityType: "DOCTOR", nowIso: OPENED });
    const details = buildValidatedDidNotMeetPayload({ category: "NOT_AVAILABLE", reasonCode: "ON_LEAVE", note: "In surgery" });
    assert.equal(details.ok, true);
    if (!details.ok) return;

    await commitVisitResolution(h.runtime, h.clock.clock, {
      entityId: doctor.id,
      outcome: "DID_NOT_MEET",
      run,
      didNotMeetDetails: details.payload,
    });

    assert.equal(await draftCount(h.db, routePlan.id, doctor.id), 0);
    assert.equal((await getDoctorExecutionMeta(h.db, subjectId))?.completedVisitStage, 4);
    const [row] = await visitRows(h.db);
    assert.deepEqual(row?.raw.didNotMeetDetails, { category: "NOT_AVAILABLE", reasonCode: "ON_LEAVE", note: "In surgery" });
    assert.equal(row?.raw.doctorVisitExecution, undefined);
    const payload = row?.item.payload;
    assert.equal(payload && "did_not_meet_reason" in payload ? payload.did_not_meet_reason : null, "In surgery");
  });

  it("does not advance a disputed Visit 9 or a post-handover visit", async () => {
    const disputed = doctorAt(BASE);
    const disputeRun = await checkedIn(disputed);
    await seedDoctor(disputeRun.h.db, disputeRun.subjectId, 8);
    await commitVisitResolution(disputeRun.h.runtime, disputeRun.h.clock.clock, {
      entityId: disputed.id,
      outcome: disputeRun.run.evaluation.mode,
      run: disputeRun.run,
      doctorVisitExecution: doctorForm(9, { visit9Confirmation: { agreesWithProposedProfile: false, disputeReason: "The tier is wrong" } }),
    });
    assert.equal((await getDoctorExecutionMeta(disputeRun.h.db, disputeRun.subjectId))?.completedVisitStage, 8);

    const later = doctorAt(north(900));
    const handover = await checkedIn(later);
    await seedDoctor(handover.h.db, handover.subjectId, 9);
    await commitVisitResolution(handover.h.runtime, handover.h.clock.clock, {
      entityId: later.id,
      outcome: handover.run.evaluation.mode,
      run: handover.run,
      doctorVisitExecution: doctorForm(10, { evidenceLadder: 1 }),
    });
    assert.equal((await getDoctorExecutionMeta(handover.h.db, handover.subjectId))?.completedVisitStage, 9);
  });

  it("enqueues chemistAuditExecution and hides that shop's launch survey offline", async () => {
    const chemist = chemistAt(BASE);
    const { h, routePlan, subjectId, run } = await checkedIn(chemist);
    await saveVisitBundle(h.db, {
      products: [{ id: PRODUCT_ID, name: "Cough Syrup", category: "Respiratory", defaultCompetitors: ["Dolo 650"] }],
      launchSurveys: [
        {
          id: SURVEY_ID,
          title: "Cough syrup launch",
          productName: "Cough Syrup",
          categoryName: "Respiratory",
          areaIds: [AREA_ID],
          startsAt: "2026-12-01T00:00:00.000Z",
          endsAt: "2026-12-31T00:00:00.000Z",
          completedChemistIds: [],
        },
      ],
      doctors: {},
    });
    assert.equal((await getActiveLaunchSurveyForChemist(h.db, subjectId, AREA_ID, NOW))?.id, SURVEY_ID);
    await loadOrStartVisitDraft(h.db, { routePlanId: routePlan.id, entityId: chemist.id, entityType: "CHEMIST", nowIso: OPENED });

    await commitVisitResolution(h.runtime, h.clock.clock, {
      entityId: chemist.id,
      outcome: run.evaluation.mode,
      run,
      chemistAuditExecution: chemistForm({
        launchSurveyResponse: {
          surveyId: SURVEY_ID,
          categoryMovement: "FAST_MOVING",
          leadingBrand: "Dolo 650",
          salesDriver: "DOCTOR_RX",
          stockingInterest: "READY_NOW",
        },
      }),
    });

    assert.equal(await draftCount(h.db, routePlan.id, chemist.id), 0);
    assert.equal(await getActiveLaunchSurveyForChemist(h.db, subjectId, AREA_ID, NOW), null);
    const [row] = await visitRows(h.db);
    const audit = row?.raw.chemistAuditExecution as { launchSurveyResponse?: { surveyId: string } };
    assert.equal(audit.launchSurveyResponse?.surveyId, SURVEY_ID);
    const stored = await h.db.getFirstAsync<{ completed_chemist_ids_json: string }>(
      "SELECT completed_chemist_ids_json FROM launch_surveys WHERE id = ?",
      [SURVEY_ID],
    );
    assert.deepEqual(JSON.parse(stored?.completed_chemist_ids_json ?? "[]"), [subjectId]);
  });

  it("refuses an invalid doctor form before any visit row or stage change", async () => {
    const doctor = doctorAt(BASE);
    const { h, routePlan, subjectId, run } = await checkedIn(doctor);
    await seedDoctor(h.db, subjectId, 2);
    await loadOrStartVisitDraft(h.db, { routePlanId: routePlan.id, entityId: doctor.id, entityType: "DOCTOR", nowIso: OPENED });

    await assert.rejects(
      () =>
        commitVisitResolution(h.runtime, h.clock.clock, {
          entityId: doctor.id,
          outcome: run.evaluation.mode,
          run,
          doctorVisitExecution: { visitStage: 1 } as DoctorVisitExecution,
        }),
      (err: unknown) => err instanceof VisitExecutionInputError && err.errors.length > 0,
    );

    assert.equal(await draftCount(h.db, routePlan.id, doctor.id), 1);
    assert.equal((await getDoctorExecutionMeta(h.db, subjectId))?.completedVisitStage, 2);
    assert.equal((await visitRows(h.db)).length, 0);
  });

  it("propagates mocked GPS silently onto VISIT_SUBMISSION.gpsMocked (submit-time fix or earlier pin mockedSeen)", async () => {
    const doctor = doctorAt(BASE);
    const { h, subjectId, run } = await checkedIn(doctor);
    await seedDoctor(h.db, subjectId, 0);

    // Clean submit: no gpsMocked key.
    await commitVisitResolution(h.runtime, h.clock.clock, {
      entityId: doctor.id,
      outcome: run.evaluation.mode,
      run,
      doctorVisitExecution: doctorForm(1),
    });
    const [clean] = await visitRows(h.db);
    assert.ok(clean);
    assert.equal(clean.raw.gpsMocked, undefined);
    const cleanSent = buildSyncBatchBody([clean.item]);
    assert.equal((cleanSent.items[0]?.payload as { gpsMocked?: boolean }).gpsMocked, undefined);

    // Fresh stop: sniper returns a mocked doorstep fix — still allowed, payload flags gpsMocked.
    const mockedDoctor = doctorAt(north(900));
    const mocked = await checkedIn(mockedDoctor);
    await seedDoctor(mocked.h.db, mocked.subjectId, 0);
    const mockedRun = {
      evaluation: mocked.run.evaluation,
      fix: mocked.h.clock.fix(north(12, { lat: mockedDoctor.latitude!, lng: mockedDoctor.longitude! }), {
        accuracyM: 6,
        mocked: true,
      }),
    };
    assert.equal(mockedRun.fix.mocked, true);
    await commitVisitResolution(mocked.h.runtime, mocked.h.clock.clock, {
      entityId: mockedDoctor.id,
      outcome: "ON_SITE",
      run: { evaluation: { allowed: true, mode: "ON_SITE", distanceM: 12, watermark: null }, fix: mockedRun.fix },
      doctorVisitExecution: doctorForm(1),
    });
    const [flagged] = await visitRows(mocked.h.db);
    assert.ok(flagged);
    assert.equal(flagged.raw.gpsMocked, true);
    const sent = buildSyncBatchBody([flagged.item]);
    assert.equal((sent.items[0]?.payload as { gpsMocked?: boolean }).gpsMocked, true);

    // Earlier mocked ping on the pin (without unlocking) still sets gpsMocked even if submit fix is clean.
    const watermarkDoctor = doctorAt(north(1800));
    const watermark = await checkedIn(watermarkDoctor);
    await seedDoctor(watermark.h.db, watermark.subjectId, 0);
    await watermark.h.runtime.handleLocationPing(
      watermark.h.clock.fix(north(5, { lat: watermarkDoctor.latitude!, lng: watermarkDoctor.longitude! }), { mocked: true }),
    );
    await commitVisitResolution(watermark.h.runtime, watermark.h.clock.clock, {
      entityId: watermarkDoctor.id,
      outcome: watermark.run.evaluation.mode,
      run: watermark.run,
      doctorVisitExecution: doctorForm(1),
    });
    const [fromPin] = await visitRows(watermark.h.db);
    assert.ok(fromPin);
    assert.equal(fromPin.raw.gpsMocked, true);
  });
});
