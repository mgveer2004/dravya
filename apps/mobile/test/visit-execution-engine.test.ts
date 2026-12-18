import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { getQuestionsForStage, NOT_OBSERVED_OPTION_CODE, type Question } from "@dravya/shared";
import {
  buildValidatedChemistPayload,
  buildValidatedDidNotMeetPayload,
  buildValidatedDoctorPayload,
  getApplicableLaunchSurvey,
  isKnownQuestionCode,
  questionsForStage,
  resolveDoctorNextVisitStage,
  visitStageTitle,
  type ChemistAuditDraft,
  type DoctorAnswerDraft,
  type DoctorVisitDraft,
} from "../src/features/visits/execution-engine";

const PRODUCT_ID = "00000000-0000-4000-8000-000000000301";
const DOCTOR_ID = "00000000-0000-4000-8000-000000000302";
const CHEMIST_ID = "00000000-0000-4000-8000-000000000303";
const AREA_ID = "00000000-0000-4000-8000-000000000304";
const OPENED = "2026-12-14T04:00:00.000Z";
const SUBMITTED = "2026-12-14T04:02:00.000Z";

const plainOption = (question: Question) =>
  question.options.find((option) => option.code !== NOT_OBSERVED_OPTION_CODE && option.code !== "OTHER" && !option.allowsOtherText && !option.capturesWhatsapp);

function stageAnswers(stage: number, overrides: Record<string, Partial<DoctorAnswerDraft>> = {}): DoctorAnswerDraft[] {
  return getQuestionsForStage(stage).map((question) => {
    const over = overrides[question.code];
    if (over?.optionCode === NOT_OBSERVED_OPTION_CODE) {
      return { questionCode: question.code, optionCode: NOT_OBSERVED_OPTION_CODE, sourceTag: over.sourceTag, otherText: over.otherText };
    }
    const option = plainOption(question);
    if (!option) throw new Error(`No plain option for ${question.code}`);
    return { questionCode: question.code, optionCode: over?.optionCode ?? option.code, sourceTag: over?.sourceTag ?? "SAW_MYSELF", ...over };
  });
}

function doctorDraft(stage: number, overrides: Partial<DoctorVisitDraft> = {}): DoctorVisitDraft {
  return {
    visitStage: stage,
    timeSpent: "THREE_TO_FIVE_MIN",
    evidenceLadder: 2,
    productsDetailedIds: [PRODUCT_ID],
    samplesGiven: [],
    nextStepAgreed: "FOLLOW_UP_VISIT",
    answers: stageAnswers(stage),
    formOpenedAt: OPENED,
    ...overrides,
  };
}

const chemistDraft = (overrides: Partial<ChemistAuditDraft> = {}): ChemistAuditDraft => ({
  linkedDoctorRcpa: [],
  topCompetitorBrand: "Dolo 650",
  competitorIssue: "NONE",
  shelfStocks: [{ productId: PRODUCT_ID, status: "IN_STOCK", shelfUnits: 4 }],
  dravyaCounterIssue: "NONE",
  pobAmountInr: 800,
  formOpenedAt: OPENED,
  ...overrides,
});

describe("doctor stage and launch survey selection", () => {
  it("resolves the next visit stage: 0 → 1, 8 → 9, 9 → 10", () => {
    assert.equal(resolveDoctorNextVisitStage(0), 1);
    assert.equal(resolveDoctorNextVisitStage(8), 9);
    assert.equal(resolveDoctorNextVisitStage(9), 10);
    assert.equal(resolveDoctorNextVisitStage(10), 10);
    assert.equal(visitStageTitle(1), "Who Is This Doctor?");
    assert.equal(visitStageTitle(10), null);
    assert.equal(questionsForStage(1).length, 5);
    assert.match(questionsForStage(1)[0]?.options[0]?.display ?? "", /\(.+\)/);
    assert.equal(isKnownQuestionCode("V1_Q1"), true);
    assert.equal(isKnownQuestionCode("NOPE"), false);
  });

  it("hides a launch survey the chemist has already completed, and ignores other areas", () => {
    const done = { id: "done", areaIds: [AREA_ID], completedChemistIds: [CHEMIST_ID] };
    const open = { id: "open", areaIds: [AREA_ID], completedChemistIds: [] as string[] };
    const elsewhere = { id: "elsewhere", areaIds: ["00000000-0000-4000-8000-000000000399"], completedChemistIds: [] as string[] };

    assert.equal(getApplicableLaunchSurvey([done, open, elsewhere], CHEMIST_ID, AREA_ID)?.id, "open");
    assert.equal(getApplicableLaunchSurvey([done], CHEMIST_ID, AREA_ID), null);
    assert.equal(getApplicableLaunchSurvey([open, elsewhere], "00000000-0000-4000-8000-000000000398", elsewhere.areaIds[0] ?? ""), elsewhere);
    assert.equal(getApplicableLaunchSurvey([open], CHEMIST_ID, "00000000-0000-4000-8000-000000000397"), null);
  });
});

describe("visit payload builders", () => {
  it("requires a real source tag on all 5 answers and clears it for NOT_OBSERVED", () => {
    const valid = buildValidatedDoctorPayload(doctorDraft(1), { isDispensingDoctor: false, formSubmittedAt: SUBMITTED });
    assert.equal(valid.ok, true);
    if (!valid.ok) return;
    assert.equal(valid.payload.answers.length, 5);
    assert.equal(valid.payload.formSubmittedAt, SUBMITTED);
    assert.equal(valid.payload.questionBankVersion, "v1");
    assert.ok(valid.payload.answers.every((answer) => answer.sourceTag === "SAW_MYSELF"));

    const missing = stageAnswers(1);
    const first = missing[0];
    assert.ok(first);
    const withoutTag = [{ questionCode: first.questionCode, optionCode: first.optionCode }, ...missing.slice(1)];
    const rejected = buildValidatedDoctorPayload(doctorDraft(1, { answers: withoutTag }), {
      isDispensingDoctor: false,
      formSubmittedAt: SUBMITTED,
    });
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.ok(rejected.errors.some((error) => error.path.includes("sourceTag")));

    const observed = buildValidatedDoctorPayload(
      doctorDraft(1, {
        answers: stageAnswers(1, { V1_Q1: { optionCode: NOT_OBSERVED_OPTION_CODE, sourceTag: "SAW_MYSELF", otherText: "nope" } }),
      }),
      { isDispensingDoctor: false, formSubmittedAt: SUBMITTED },
    );
    assert.equal(observed.ok, true);
    if (!observed.ok) return;
    const cleared = observed.payload.answers.find((answer) => answer.questionCode === "V1_Q1");
    assert.equal(cleared?.sourceTag, "NOT_OBSERVED");
    assert.equal(cleared?.otherText, undefined);
    assert.equal(observed.payload.answers.filter((answer) => answer.sourceTag === "SAW_MYSELF").length, 4);
  });

  it("keeps doctor Point of Business only for a dispensing doctor, and chemist Point of Business on its own field", () => {
    const stock = [{ productId: PRODUCT_ID, status: "IN_STOCK" as const, shelfUnits: 3 }];
    const draft = doctorDraft(1, { dispensingPobAmountInr: 1500, dispensingClinicStock: stock });

    const stripped = buildValidatedDoctorPayload(draft, { isDispensingDoctor: false, formSubmittedAt: SUBMITTED });
    assert.equal(stripped.ok, true);
    if (stripped.ok) {
      assert.equal("dispensingPobAmountInr" in stripped.payload, false);
      assert.equal("dispensingClinicStock" in stripped.payload, false);
    }

    const kept = buildValidatedDoctorPayload(draft, { isDispensingDoctor: true, formSubmittedAt: SUBMITTED });
    assert.equal(kept.ok, true);
    if (kept.ok) {
      assert.equal(kept.payload.dispensingPobAmountInr, 1500);
      assert.equal(kept.payload.dispensingClinicStock?.[0]?.productId, PRODUCT_ID);
    }

    const chemist = buildValidatedChemistPayload(chemistDraft(), { formSubmittedAt: SUBMITTED });
    assert.equal(chemist.ok, true);
    if (chemist.ok) {
      assert.equal(chemist.payload.pobAmountInr, 800);
      assert.equal(chemist.payload.formSubmittedAt, SUBMITTED);
    }

    const { pobAmountInr: _amount, ...noAmount } = chemistDraft({ pobAttributedDoctorIds: [DOCTOR_ID] });
    const credited = buildValidatedChemistPayload(noAmount, { formSubmittedAt: SUBMITTED });
    assert.equal(credited.ok, false);
    if (!credited.ok) assert.ok(credited.errors.some((error) => error.path.includes("pobAttributedDoctorIds")));
  });

  it("validates Did Not Meet details without a form timestamp", () => {
    const met = buildValidatedDidNotMeetPayload({ category: "NOT_AVAILABLE", reasonCode: "ON_LEAVE", note: "In surgery" });
    assert.equal(met.ok, true);
    if (met.ok) {
      assert.equal(met.payload.reasonCode, "ON_LEAVE");
      assert.equal("formSubmittedAt" in met.payload, false);
    }
    const other = buildValidatedDidNotMeetPayload({ category: "REFUSED_TO_MEET", reasonCode: "OTHER", note: "no" });
    assert.equal(other.ok, false);
  });
});

describe("doctor answer contradictions stay off the MR phone", () => {
  it("the visit engine exposes no soft-nudge evaluator", async () => {
    const engine = await import("../src/features/visits/execution-engine");
    assert.equal("evaluateDoctorSoftNudges" in engine, false);
  });

  it("DoctorVisitForm neither evaluates contradictions nor renders a yellow reminder card", () => {
    const visits = fileURLToPath(new URL("../src/features/visits", import.meta.url));
    const form = readFileSync(`${visits}/components/DoctorVisitForm.tsx`, "utf8");
    const ui = readFileSync(`${visits}/components/visit-form-ui.tsx`, "utf8");
    for (const banned of ["NudgeCard", "evaluateDoctorSoftNudges", "detectDoctorContradictions", "CX_"]) {
      assert.equal(form.includes(banned), false, banned);
    }
    assert.equal(ui.includes("NudgeCard"), false);
  });
});
