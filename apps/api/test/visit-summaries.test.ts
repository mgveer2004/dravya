import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  contradictionRuleOf,
  formatChemistAuditSummary,
  formatCoreVisitSummary,
  formatInr,
  formatProfilingSummary,
  getQuestionsForStage,
  joinList,
  SOFT_NUDGE_CODES,
  toCompetitorPresetOptionCode,
  type CoreVisitSummaryInput,
} from "@dravya/shared";

/** Pure plain-English formatters behind the EOD report and the territory handover recaps (no DB, no clock). */

const met: CoreVisitSummaryInput = {
  outcome: "MET",
  doctorName: "Dr. Sharma",
  timeSpent: "ONE_TO_THREE_MIN",
  evidenceLadder: 4,
  productsDiscussed: ["Product X", "Product Y", "Product Z"],
  samples: [{ productName: "Product X", units: 5 }],
  pobAmountInr: 1500,
  nextStep: "FOLLOW_UP_VISIT",
};

describe("formatCoreVisitSummary", () => {
  it("MR perspective: 2nd person, with samples, POB and next step", () => {
    assert.equal(
      formatCoreVisitSummary(met, { perspective: "MR" }),
      "Dr. Sharma spent 1–3 min with you, engaged well, and committed to a trial. You discussed Product X, Product Y, and Product Z. " +
        "You left 5 units of Product X as samples. POB recorded: ₹1,500. Next step agreed: Follow-up visit.",
    );
  });

  it("MANAGER perspective: 3rd person named after the MR", () => {
    assert.equal(
      formatCoreVisitSummary(met, { perspective: "MANAGER", mrName: "Rahul" }),
      "Rahul spent 1–3 min with Dr. Sharma (engaged, committed to a trial). Discussed Product X, Product Y, and Product Z. " +
        "Left 5 units of Product X as samples. POB recorded: ₹1,500. Next step agreed: Follow-up visit.",
    );
    assert.match(formatCoreVisitSummary(met, { perspective: "MANAGER" }), /^The MR spent/);
  });

  it("no samples and no POB are stated plainly; optional products / next step are omitted cleanly", () => {
    const bare: CoreVisitSummaryInput = { outcome: "MET", doctorName: "Dr. Rao", timeSpent: "UNDER_1_MIN", evidenceLadder: 0 };
    assert.equal(
      formatCoreVisitSummary(bare, { perspective: "MR" }),
      "Dr. Rao spent under 1 min with you and cut the visit short. No samples were given in this visit. No POB recorded.",
    );
    assert.equal(
      formatCoreVisitSummary({ ...bare, samples: [], pobAmountInr: 0, nextStep: "NONE" }, { perspective: "MANAGER", mrName: "Asha" }),
      "Asha spent under 1 min with Dr. Rao (cut short or refused). No samples were given in this visit. No POB recorded. No next step was agreed.",
    );
  });

  it("Did Not Meet: the reason label, the note, or both", () => {
    const dnm: CoreVisitSummaryInput = { outcome: "DID_NOT_MEET", doctorName: "Dr. Sharma", didNotMeetReasonCode: "CLINIC_CLOSED" };
    assert.equal(formatCoreVisitSummary(dnm, { perspective: "MR" }), "Could not meet Dr. Sharma (Clinic closed).");
    assert.equal(formatCoreVisitSummary(dnm, { perspective: "MANAGER", mrName: "Rahul" }), "Rahul could not meet Dr. Sharma (Clinic closed).");
    assert.equal(
      formatCoreVisitSummary({ ...dnm, didNotMeetNote: "Back on Monday" }, { perspective: "MR" }),
      "Could not meet Dr. Sharma (Clinic closed: Back on Monday).",
    );
    assert.equal(
      formatCoreVisitSummary({ ...dnm, didNotMeetReasonCode: "OTHER", didNotMeetNote: "Road blocked by a rally" }, { perspective: "MR" }),
      "Could not meet Dr. Sharma (Road blocked by a rally).",
    );
    assert.equal(formatCoreVisitSummary({ outcome: "DID_NOT_MEET" }, { perspective: "MR" }), "Could not meet the doctor (no reason given).");
  });

  it("helpers: Indian rupee grouping and list joining", () => {
    assert.deepEqual([formatInr(0), formatInr(999), formatInr(1500), formatInr(150000), formatInr(12345678)], ["₹0", "₹999", "₹1,500", "₹1,50,000", "₹1,23,45,678"]);
    assert.deepEqual([joinList([]), joinList(["A"]), joinList(["A", "B"]), joinList(["A", "B", "C"])], ["", "A", "A and B", "A, B, and C"]);
  });
});

describe("formatChemistAuditSummary", () => {
  it("groups shelf stock by status and the linked doctors by prescription answer", () => {
    const text = formatChemistAuditSummary(
      {
        outcome: "MET",
        chemistName: "Pharmacy Om",
        shelfStocks: [
          { productName: "PneumaBud", status: "IN_STOCK", shelfUnits: 12 },
          { productName: "Dramont-LC", status: "LOW", shelfUnits: 1 },
          { productName: "ExaPro", status: "OUT_OF_STOCK" },
          { productName: "DRAX-LS", status: "NEVER_STOCKED" },
        ],
        rcpa: [
          { doctorName: "Dr. Sharma", writesDravya: "REGULARLY" },
          { doctorName: "Dr. Rao", writesDravya: "NOT_SEEN" },
          { doctorName: null, writesDravya: "REGULARLY" },
        ],
      },
      { perspective: "MANAGER", mrName: "Rahul" },
    );
    assert.equal(
      text,
      "Rahul checked shelf stock for 4 products at Pharmacy Om. In stock: PneumaBud (12 units). Low: Dramont-LC (1 unit). " +
        "Out of stock: ExaPro. Never stocked: DRAX-LS. Chemist sees Dravya prescriptions regularly from Dr. Sharma and a linked doctor. " +
        "Chemist has not seen Dravya prescriptions from Dr. Rao.",
    );
  });

  it("MR perspective with nothing recorded, and Did Not Meet", () => {
    assert.equal(
      formatChemistAuditSummary({ outcome: "MET", chemistName: "Pharmacy Om" }, { perspective: "MR" }),
      "You audited Pharmacy Om. No shelf stock was recorded. No linked doctors were checked.",
    );
    assert.equal(
      formatChemistAuditSummary({ outcome: "DID_NOT_MEET", chemistName: "Pharmacy Om", didNotMeetReasonCode: "SHOP_CLOSED" }, { perspective: "MR" }),
      "Could not meet Pharmacy Om (Shop closed).",
    );
    assert.equal(
      formatChemistAuditSummary({ outcome: "DID_NOT_MEET", chemistName: "Pharmacy Om", didNotMeetReasonCode: "OWNER_AWAY" }, { perspective: "MANAGER", mrName: "Asha" }),
      "Asha could not meet Pharmacy Om (Owner or pharmacist away).",
    );
  });

  it("ends with the POB rupees when the amount is known, and omits the sentence when the source has none", () => {
    const base = {
      outcome: "MET",
      chemistName: "Pharmacy Om",
      shelfStocks: [{ productName: "PneumaBud", status: "IN_STOCK", shelfUnits: 12 }],
      rcpa: [{ doctorName: "Dr. Sharma", writesDravya: "REGULARLY" }],
    } as const;
    const prefix = "You checked shelf stock for 1 product at Pharmacy Om. In stock: PneumaBud (12 units). Chemist sees Dravya prescriptions regularly from Dr. Sharma.";
    const mr = { perspective: "MR" } as const;
    assert.equal(formatChemistAuditSummary({ ...base, pobAmountInr: 5000 }, mr), `${prefix} POB recorded: ₹5,000.`);
    assert.equal(formatChemistAuditSummary({ ...base, pobAmountInr: 150000 }, mr), `${prefix} POB recorded: ₹1,50,000.`);
    assert.equal(formatChemistAuditSummary({ ...base, pobAmountInr: 0 }, mr), `${prefix} No POB recorded.`);
    assert.equal(formatChemistAuditSummary({ ...base, pobAmountInr: null }, mr), `${prefix} No POB recorded.`);
    assert.equal(formatChemistAuditSummary({ ...base, pobAmountInr: undefined }, mr), prefix);
    assert.equal(formatChemistAuditSummary(base, mr), prefix);
    assert.equal(
      formatChemistAuditSummary({ outcome: "MET", chemistName: "Pharmacy Om", pobAmountInr: 800 }, { perspective: "MANAGER", mrName: "Asha" }),
      "Asha audited Pharmacy Om. No shelf stock was recorded. No linked doctors were checked. POB recorded: ₹800.",
    );
    assert.equal(
      formatChemistAuditSummary({ outcome: "DID_NOT_MEET", chemistName: "Pharmacy Om", didNotMeetReasonCode: "SHOP_CLOSED", pobAmountInr: 5000 }, mr),
      "Could not meet Pharmacy Om (Shop closed).",
      "a Did Not Meet never mentions POB",
    );
  });
});

describe("formatProfilingSummary (manager-only)", () => {
  it("returns the stage's answered questions in bank order with human-readable labels", () => {
    const questions = getQuestionsForStage(1);
    const [first, second] = questions;
    const answers = [
      { questionCode: second!.code, optionCode: second!.options[0]!.code },
      { questionCode: first!.code, optionCode: first!.options[1]!.code },
    ];
    assert.deepEqual(formatProfilingSummary({ visitStage: 1, answers }), [
      { question_code: first!.code, question: first!.prompt, answer: first!.options[1]!.label },
      { question_code: second!.code, question: second!.prompt, answer: second!.options[0]!.label },
    ]);
  });

  it("appends free text to an 'other' answer", () => {
    for (let stage = 1; stage <= 9; stage += 1) {
      for (const q of getQuestionsForStage(stage)) {
        const other = q.options.find((o) => o.allowsOtherText);
        if (!other) continue;
        const [item] = formatProfilingSummary({ visitStage: stage, answers: [{ questionCode: q.code, optionCode: other.code, otherText: "  Ayurvedic only " }] });
        assert.equal(item!.answer, `${other.label}: Ayurvedic only`);
        return;
      }
    }
    assert.fail("the question bank has no 'other' option to exercise");
  });

  it("reads a competitor preset as the brand name", () => {
    const [v3q1] = getQuestionsForStage(3);
    const [item] = formatProfilingSummary({ visitStage: 3, answers: [{ questionCode: v3q1!.code, optionCode: toCompetitorPresetOptionCode("Asthalin") }] });
    assert.equal(item?.answer, "Asthalin");
  });

  it("is empty for Visit 10+, no answers, and skips codes outside the stage or the bank", () => {
    const [q] = getQuestionsForStage(2);
    assert.deepEqual(formatProfilingSummary({ visitStage: 10, answers: [{ questionCode: q!.code, optionCode: q!.options[0]!.code }] }), []);
    assert.deepEqual(formatProfilingSummary({ visitStage: 2, answers: [] }), []);
    assert.deepEqual(
      formatProfilingSummary({
        visitStage: 2,
        answers: [
          { questionCode: getQuestionsForStage(5)[0]!.code, optionCode: getQuestionsForStage(5)[0]!.options[0]!.code },
          { questionCode: q!.code, optionCode: "NOT_A_REAL_OPTION" },
        ],
      }),
      [],
    );
  });
});

describe("Pass B.2: SOFT_NUDGE coaching messages are neutral 3rd-person manager wording", () => {
  it("every soft nudge names the MR (or the doctor) and never addresses the reader", () => {
    for (const code of SOFT_NUDGE_CODES) {
      const message = contradictionRuleOf(code)!.message;
      assert.doesNotMatch(message, /\b(you|your|please)\b/i, code);
      assert.doesNotMatch(message, /Point of Business/, code);
    }
    assert.equal(contradictionRuleOf("CX_CORE_TIME")!.message, "MR spent under one minute with the doctor today, though the doctor usually gives five minutes or more.");
    assert.equal(contradictionRuleOf("CX_8")!.message, "MR chose WhatsApp, but there is no WhatsApp number on file for this doctor.");
    assert.equal(contradictionRuleOf("CX_6")!.message, "MR noted the doctor is clearly warming up, yet marked the conversation as tense or difficult.");
    assert.match(contradictionRuleOf("CX_3")!.message, /\bPOB\b/);
  });
});
