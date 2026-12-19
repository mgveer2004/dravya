import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DoctorVisitExecutionSchema, getQuestionsForStage, NOT_OBSERVED_OPTION_CODE } from "@dravya/shared";
import { buildDoctorForm, doctorForm, type DoctorFormState, type StageAnswerDraft } from "../src/features/visits/doctor-form-model";

const PRODUCT_ID = "00000000-0000-4000-8000-000000000501";
const INPUT = { isDispensingDoctor: false, formOpenedAt: "2026-12-14T04:00:00.000Z", formSubmittedAt: "2026-12-14T04:03:00.000Z" };

function answersFor(stage: number): Record<string, StageAnswerDraft> {
  return Object.fromEntries(
    getQuestionsForStage(stage).map((question) => {
      const option = question.options.find(
        (o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp,
      );
      if (!option) throw new Error(question.code);
      return [question.code, { optionCode: option.code, sourceTag: "SAW_MYSELF", otherText: "", capturedWhatsappNumber: "" }];
    }),
  );
}

function filled(stage: number, over: Partial<DoctorFormState> = {}): DoctorFormState {
  return doctorForm({
    step: 2,
    timeSpent: "THREE_TO_FIVE_MIN",
    evidenceLadder: 2,
    productsDetailedIds: [PRODUCT_ID],
    samplesChoice: "NO",
    nextStepAgreed: "FOLLOW_UP_VISIT",
    answers: answersFor(stage),
    ...over,
  });
}

describe("doctor form model: Visit 9 confirmation guard", () => {
  it("blocks a met Visit 9 until the MR confirms or disputes the summary", () => {
    const built = buildDoctorForm(filled(9), { ...INPUT, visitStage: 9 });
    assert.equal(built.ok, false);
    if (built.ok) return;
    assert.deepEqual(built.errors, { visit9: "Confirm or dispute the Visit 1–8 summary." });
    assert.equal(built.step, 2);
  });

  it("blocks a dispute with a blank or whitespace-only reason", () => {
    for (const visit9Reason of ["", "   "]) {
      const built = buildDoctorForm(filled(9, { visit9Choice: "DISPUTE", visit9Reason }), { ...INPUT, visitStage: 9 });
      assert.equal(built.ok, false, JSON.stringify(visit9Reason));
      if (built.ok) return;
      assert.deepEqual(built.errors, { visit9: "Add a short reason for the dispute." });
      assert.equal(built.step, 2);
    }
  });

  it("passes an Agree with agreesWithProposedProfile = true", () => {
    const built = buildDoctorForm(filled(9, { visit9Choice: "CONFIRM" }), { ...INPUT, visitStage: 9 });
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.deepEqual(built.payload.visit9Confirmation, { agreesWithProposedProfile: true });
  });

  it("passes a Dispute with a trimmed, non-empty reason", () => {
    const built = buildDoctorForm(filled(9, { visit9Choice: "DISPUTE", visit9Reason: "  The tier should be different " }), {
      ...INPUT,
      visitStage: 9,
    });
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.deepEqual(built.payload.visit9Confirmation, { agreesWithProposedProfile: false, disputeReason: "The tier should be different" });
  });

  it("never asks for a choice outside Visit 9", () => {
    const built = buildDoctorForm(filled(8), { ...INPUT, visitStage: 8 });
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.equal(built.payload.visit9Confirmation, undefined);
  });

  it("a Visit 9 payload already queued without a confirmation still passes the shared schema", () => {
    const built = buildDoctorForm(filled(9, { visit9Choice: "CONFIRM" }), { ...INPUT, visitStage: 9 });
    assert.equal(built.ok, true);
    if (!built.ok) return;
    const { visit9Confirmation: _confirmation, ...legacy } = built.payload;
    assert.equal(DoctorVisitExecutionSchema.safeParse(legacy).success, true);
    assert.equal(DoctorVisitExecutionSchema.safeParse({ ...legacy, visit9Confirmation: {} }).success, true);
  });
});
