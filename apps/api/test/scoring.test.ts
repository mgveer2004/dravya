import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyProfileHysteresis,
  computeAnswerEffectiveWeight,
  computeMrReliabilityR,
  computeRecencyDecayD,
  DOCTOR_PROFILE_GUIDES,
  DOCTOR_PROFILES,
  DYNAMIC_HALF_LIFE_DAYS,
  NOT_OBSERVED_OPTION_CODE,
  PRACTICE_HALF_LIFE_DAYS,
  PROFILE_SIGNAL_MATRIX,
  profileSignalsFor,
  QUESTION_BANK,
  recencyHalfLifeDaysFor,
  scoreDoctorProfiles,
  type DoctorProfile,
  type DoctorProfileScores,
  type MrReliabilitySignals,
  type WeightedAnswer,
} from "@dravya/shared";

const NO_SIGNALS: MrReliabilitySignals = {
  totalVisitsEvaluated: 0,
  speedTapCount: 0,
  cloneCount: 0,
  contradictionCount: 0,
  cv2MismatchCount: 0,
  chemistCorroboratedCount: 0,
  pobVerifiedCount: 0,
  jointVerifiedCount: 0,
  jointDisputedCount: 0,
  mockGpsCount: 0,
  clockTamperCount: 0,
};
const r = (over: Partial<MrReliabilitySignals>) => computeMrReliabilityR({ ...NO_SIGNALS, ...over });

const scores = (over: Partial<Record<DoctorProfile, number>>): DoctorProfileScores =>
  Object.fromEntries(DOCTOR_PROFILES.map((p) => [p, over[p] ?? 0])) as DoctorProfileScores;

const answer = (questionCode: string, optionCode: string, over: Partial<WeightedAnswer> = {}): WeightedAnswer => ({
  questionCode,
  optionCode,
  effectiveWeight: 0.63,
  ageDays: 0,
  ...over,
});

/** Visit 1 + Visit 2 observations of a guideline-led, academic doctor. */
const EVIDENCE_DOCTOR: WeightedAnswer[] = [
  answer("V1_Q1", "CLINICAL_FORMAL"),
  answer("V1_Q2", "ACADEMIC_MATERIAL"),
  answer("V1_Q3", "MANAGED_ACCESSIBLE"),
  answer("V1_Q4", "AUTHORITATIVE_STRICT"),
  answer("V1_Q5", "ACTIVELY_ENGAGED"),
  answer("V2_Q1", "MODERATE_20_50"),
  answer("V2_Q2", "GENERAL_MIXED"),
  answer("V2_Q3", "PREVENTIVE_ROUTINE"),
  answer("V2_Q4", "HOSPITAL_PHARMACY"),
  answer("V2_Q5", "SELECTIVE"),
];

describe("Step 5A scoring (pure)", () => {
  describe("w = S x R x Q x D", () => {
    it("decays by half every half-life: 90 days for practice questions, 45 for brand / prescription questions", () => {
      assert.equal(computeRecencyDecayD(0, 90), 1);
      assert.equal(computeRecencyDecayD(90, 90), 0.5);
      assert.equal(computeRecencyDecayD(180, 90), 0.25);
      assert.equal(computeRecencyDecayD(45, 45), 0.5);
      assert.equal(computeRecencyDecayD(-10, 90), 1, "a clock-skewed future answer is fresh, never boosted");
      assert.equal(computeRecencyDecayD(Number.NaN, 90), 0);
      assert.equal(computeRecencyDecayD(10, 0), 0);

      for (const stage of [1, 2, 4, 5, 6, 8, 9]) assert.equal(recencyHalfLifeDaysFor(`V${stage}_Q1`), PRACTICE_HALF_LIFE_DAYS, `V${stage}`);
      for (const stage of [3, 7]) assert.equal(recencyHalfLifeDaysFor(`V${stage}_Q5`), DYNAMIC_HALF_LIFE_DAYS, `V${stage}`);
      assert.equal(PRACTICE_HALF_LIFE_DAYS, 90);
      assert.equal(DYNAMIC_HALF_LIFE_DAYS, 45);
    });

    it("multiplies the four factors and clamps to [0, 1]", () => {
      const w = computeAnswerEffectiveWeight({ sourceWeightS: 0.9, mrReliabilityR: 0.7, qualityMultiplierQ: 1, decayD: 1 });
      assert.ok(Math.abs(w - 0.63) < 1e-9);
      const speedTapHalfLife = computeAnswerEffectiveWeight({
        sourceWeightS: 0.8,
        mrReliabilityR: 1,
        qualityMultiplierQ: 0.3,
        decayD: computeRecencyDecayD(45, recencyHalfLifeDaysFor("V3_Q5")),
      });
      assert.ok(Math.abs(speedTapHalfLife - 0.12) < 1e-9);
      assert.equal(computeAnswerEffectiveWeight({ sourceWeightS: 0.4, mrReliabilityR: 0.7, qualityMultiplierQ: 0, decayD: 1 }), 0);
      assert.equal(computeAnswerEffectiveWeight({ sourceWeightS: 2, mrReliabilityR: 2, qualityMultiplierQ: 1, decayD: 1 }), 1);
      assert.equal(computeAnswerEffectiveWeight({ sourceWeightS: -1, mrReliabilityR: 0.7, qualityMultiplierQ: 1, decayD: 1 }), 0);
    });
  });

  describe("MR reliability R", () => {
    it("starts at the 0.70 prior and stays inside [0.20, 1.00]", () => {
      assert.equal(r({}).reliabilityR, 0.7);
      const worst = r({ totalVisitsEvaluated: 10, cloneCount: 10, speedTapCount: 10, contradictionCount: 10, cv2MismatchCount: 10, jointDisputedCount: 10 });
      assert.equal(worst.reliabilityR, 0.2);
      assert.ok(worst.breakdown.unclampedR < 0.2);
      const best = r({ totalVisitsEvaluated: 50, chemistCorroboratedCount: 50, pobVerifiedCount: 50, jointVerifiedCount: 50 });
      assert.equal(best.reliabilityR, 1);
      assert.equal(best.breakdown.unclampedR, 1.06);
    });

    it("penalises speed taps, clones, contradictions and CV-2 mismatches as a rate over visits + 5", () => {
      assert.equal(r({ totalVisitsEvaluated: 10, speedTapCount: 2 }).reliabilityR, 0.647);
      assert.equal(r({ totalVisitsEvaluated: 5, cloneCount: 1 }).reliabilityR, 0.65);
      assert.equal(r({ totalVisitsEvaluated: 5, contradictionCount: 2 }).reliabilityR, 0.65);
      assert.equal(r({ totalVisitsEvaluated: 4, cv2MismatchCount: 1 }).reliabilityR, 0.65);
      // One slip in one visit hurts less than the same habit across a full window.
      assert.ok(r({ totalVisitsEvaluated: 1, cloneCount: 1 }).reliabilityR > r({ totalVisitsEvaluated: 40, cloneCount: 40 }).reliabilityR);
      const { breakdown } = r({ totalVisitsEvaluated: 10, speedTapCount: 2 });
      assert.equal(breakdown.penalties.speedTap, 0.053);
      assert.equal(breakdown.evidenceVisits, 10);
    });

    it("rewards RCPA-corroborated claims, verified POB and ASM-confirmed joint visits, each capped; ASM disputes cost 0.10 each up to 0.30", () => {
      assert.equal(r({ chemistCorroboratedCount: 1 }).reliabilityR, 0.73);
      assert.equal(r({ chemistCorroboratedCount: 99 }).reliabilityR, 0.85);
      assert.equal(r({ pobVerifiedCount: 1 }).reliabilityR, 0.72);
      assert.equal(r({ pobVerifiedCount: 99 }).reliabilityR, 0.76);
      assert.equal(r({ jointVerifiedCount: 1 }).reliabilityR, 0.75);
      assert.equal(r({ jointVerifiedCount: 99 }).reliabilityR, 0.85);
      assert.equal(r({ jointDisputedCount: 1 }).reliabilityR, 0.6);
      assert.equal(r({ jointDisputedCount: 99 }).reliabilityR, 0.4);
      assert.equal(r({ jointVerifiedCount: 1, jointDisputedCount: 1 }).reliabilityR, 0.65);
      const { breakdown } = r({ jointDisputedCount: 2 });
      assert.equal(breakdown.penalties.jointDisputed, 0.2);
    });

    it("penalises mock-GPS spoofing per event (capped) and clock tampering as a rate; mock visits never dilute the rate base", () => {
      assert.equal(r({ mockGpsCount: 1 }).reliabilityR, 0.5);
      assert.equal(r({ mockGpsCount: 2 }).reliabilityR, 0.3);
      assert.equal(r({ mockGpsCount: 3 }).reliabilityR, 0.2);
      assert.equal(r({ mockGpsCount: 99 }).reliabilityR, 0.2);
      assert.equal(r({ mockGpsCount: 1 }).breakdown.penalties.mockGps, 0.2);

      assert.equal(r({ totalVisitsEvaluated: 5, clockTamperCount: 1 }).reliabilityR, 0.66);
      assert.equal(r({ totalVisitsEvaluated: 5, clockTamperCount: 1 }).breakdown.penalties.clockTamper, 0.04);
      // Mock-GPS visits are excluded from totalVisitsEvaluated by the engine, so a lone spoofer still hits the floor fast.
      assert.equal(r({ totalVisitsEvaluated: 0, mockGpsCount: 3 }).reliabilityR, 0.2);
    });
  });

  describe("hysteresis", () => {
    it("enters a profile only at >= 60 with a >= 15 point lead", () => {
      const enter = applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 60, PRICE_VALUE_FOCUSED: 45 }), null, true);
      assert.deepEqual(enter, { primaryProfile: "EVIDENCE_DRIVEN", secondaryProfile: "PRICE_VALUE_FOCUSED", hysteresisState: "ENTERED" });
      assert.equal(applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 59.9, PRICE_VALUE_FOCUSED: 10 }), null, true).primaryProfile, null);
      assert.equal(applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 75, PRICE_VALUE_FOCUSED: 60.1 }), null, true).primaryProfile, null);
      assert.equal(applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 90 }), null, false).primaryProfile, null, "never without sufficient data");
    });

    it("keeps the current primary until it falls below 45 or a rival leads it by >= 15", () => {
      const held = applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 45, HIGH_VOLUME_PRAGMATIST: 59.9 }), "EVIDENCE_DRIVEN", true);
      assert.deepEqual(held, { primaryProfile: "EVIDENCE_DRIVEN", secondaryProfile: "HIGH_VOLUME_PRAGMATIST", hysteresisState: "RETAINED" });

      const stillHeld = applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 50, HIGH_VOLUME_PRAGMATIST: 64 }), "EVIDENCE_DRIVEN", true);
      assert.equal(stillHeld.primaryProfile, "EVIDENCE_DRIVEN", "a 14-point lead is not an overtake");

      const overtaken = applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 45, HIGH_VOLUME_PRAGMATIST: 60 }), "EVIDENCE_DRIVEN", true);
      assert.deepEqual(overtaken, { primaryProfile: "HIGH_VOLUME_PRAGMATIST", secondaryProfile: "EVIDENCE_DRIVEN", hysteresisState: "SWITCHED" });

      const faded = applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 44.9, HIGH_VOLUME_PRAGMATIST: 50 }), "EVIDENCE_DRIVEN", true);
      assert.deepEqual(faded, { primaryProfile: null, secondaryProfile: null, hysteresisState: "DROPPED" });

      const lostData = applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 80 }), "EVIDENCE_DRIVEN", false);
      assert.equal(lostData.hysteresisState, "DROPPED");
    });

    it("names a secondary only at >= 45 and only alongside a primary", () => {
      assert.equal(applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 80, PATIENT_OUTCOME_CENTRIC: 44.9 }), null, true).secondaryProfile, null);
      assert.equal(applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 80, PATIENT_OUTCOME_CENTRIC: 45 }), null, true).secondaryProfile, "PATIENT_OUTCOME_CENTRIC");
      assert.equal(applyProfileHysteresis(scores({ EVIDENCE_DRIVEN: 55, PATIENT_OUTCOME_CENTRIC: 50 }), null, true).secondaryProfile, null);
    });
  });

  describe("doctor profiles, tier and Dravya stage", () => {
    it("needs >= 2 stages and >= 6 effective answers; otherwise INSUFFICIENT_DATA with no primary", () => {
      const oneStage = scoreDoctorProfiles(EVIDENCE_DOCTOR.slice(0, 5));
      assert.equal(oneStage.confidence, "INSUFFICIENT_DATA");
      assert.equal(oneStage.primaryProfile, null);
      assert.equal(oneStage.distinctStageCount, 1);

      const fewAnswers = scoreDoctorProfiles([...EVIDENCE_DOCTOR.slice(0, 3), ...EVIDENCE_DOCTOR.slice(5, 7)]);
      assert.equal(fewAnswers.confidence, "INSUFFICIENT_DATA");
      assert.equal(fewAnswers.effectiveAnswerCount, 5);
    });

    it("profiles an evidence-led doctor from Visits 1-2 and keeps him through a contrary but weak visit", () => {
      const result = scoreDoctorProfiles(EVIDENCE_DOCTOR);
      assert.equal(result.primaryProfile, "EVIDENCE_DRIVEN");
      assert.equal(result.confidence, "EMERGING");
      assert.equal(result.hysteresisState, "ENTERED");
      assert.ok(result.scores.EVIDENCE_DRIVEN >= 60, JSON.stringify(result.scores));
      assert.equal(result.effectiveAnswerCount, 10);
      assert.equal(result.distinctStageCount, 2);
      assert.equal(result.tier, "B");
      assert.equal(result.dravyaStage, "AWARE");

      const noisy = [
        ...EVIDENCE_DOCTOR,
        answer("V4_Q1", "PATIENT_AFFORDABILITY", { effectiveWeight: 0.12 }),
        answer("V4_Q2", "QUICK_VERBAL_SUMMARY", { effectiveWeight: 0.12 }),
      ];
      const kept = scoreDoctorProfiles(noisy, { primaryProfile: "EVIDENCE_DRIVEN" });
      assert.equal(kept.primaryProfile, "EVIDENCE_DRIVEN");
      assert.equal(kept.hysteresisState, "RETAINED");
    });

    it("normalizes each profile on its own: a Stages 1-6 doctor holds Primary >= 60 AND Secondary >= 45 at once", () => {
      // An evidence-led physician who also cares about patient outcomes, visited every two weeks, all SAW_MYSELF
      // (S = 0.9) by a prior-reliability MR (R = 0.70), clean (Q = 1), decayed by age.
      const visits: ReadonlyArray<readonly [ageDays: number, answers: ReadonlyArray<readonly [string, string]>]> = [
        [70, [["V1_Q1", "CLINICAL_FORMAL"], ["V1_Q2", "ACADEMIC_MATERIAL"], ["V1_Q3", "MANAGED_ACCESSIBLE"], ["V1_Q4", "EMPATHETIC_COMFORTING"], ["V1_Q5", "ACTIVELY_ENGAGED"]]],
        [56, [["V2_Q1", "MODERATE_20_50"], ["V2_Q2", "GERIATRIC"], ["V2_Q3", "MOSTLY_CHRONIC"], ["V2_Q4", "HOSPITAL_PHARMACY"], ["V2_Q5", "SELECTIVE"]]],
        [42, [["V3_Q1", "NO_SINGLE_MAIN_BRAND"], ["V3_Q2", "MIX_BRANDED_AFFORDABLE"], ["V3_Q3", "ROTATES_2_3_BRANDS"], ["V3_Q4", "MODERATE_ACTIVITY"], ["V3_Q5", "YES_OCCASIONALLY"]]],
        [28, [["V4_Q1", "CLINICAL_PROOF"], ["V4_Q2", "READ_CLINICAL_DATA"], ["V4_Q3", "FIVE_PLUS_MIN"], ["V4_Q4", "PRACTICAL_PATIENT"], ["V4_Q5", "PUSHES_BACK_CHALLENGES"]]],
        [14, [["V5_Q1", "MODERATE"], ["V5_Q2", "NO_ISSUES"], ["V5_Q3", "SIDE_EFFECTS"], ["V5_Q4", "NEEDS_MORE_PROOF"]]],
        [1, [["V6_Q1", "POSITIVE"], ["V6_Q2", "SIDE_EFFECT_REPORTED"], ["V6_Q3", "STEADY_YEAR_ROUND"], ["V6_Q4", "PROPERLY_STOCKED"], ["V6_Q5", "NEEDS_STRONGER_PROOF"]]],
      ];
      const history = visits.flatMap(([ageDays, answers]) =>
        answers.map(([questionCode, optionCode]) =>
          answer(questionCode, optionCode, {
            ageDays,
            effectiveWeight: computeAnswerEffectiveWeight({
              sourceWeightS: 0.9,
              mrReliabilityR: 0.7,
              qualityMultiplierQ: 1,
              decayD: computeRecencyDecayD(ageDays, recencyHalfLifeDaysFor(questionCode)),
            }),
          }),
        ),
      );

      const result = scoreDoctorProfiles(history);
      assert.equal(result.distinctStageCount, 6);
      assert.equal(result.effectiveAnswerCount, 29);
      assert.equal(result.primaryProfile, "EVIDENCE_DRIVEN", JSON.stringify(result.scores));
      assert.equal(result.secondaryProfile, "PATIENT_OUTCOME_CENTRIC", JSON.stringify(result.scores));
      assert.ok(result.scores.EVIDENCE_DRIVEN >= 60, JSON.stringify(result.scores));
      assert.ok(result.scores.PATIENT_OUTCOME_CENTRIC >= 45, JSON.stringify(result.scores));
      assert.ok(result.scores.EVIDENCE_DRIVEN - result.scores.PATIENT_OUTCOME_CENTRIC >= 15, "the primary still needs its 15-point lead");
      assert.ok(
        result.scores.EVIDENCE_DRIVEN + result.scores.PATIENT_OUTCOME_CENTRIC > 100,
        "independent denominators: a shared one could never let 60 + 45 coexist",
      );
      assert.equal(result.confidence, "ESTABLISHED");
      assert.equal(result.hysteresisState, "ENTERED");
      for (const profile of ["HIGH_VOLUME_PRAGMATIST", "BRAND_LOYAL_TRADITIONALIST", "PRICE_VALUE_FOCUSED"] as const) {
        assert.ok(result.scores[profile] < 45, `${profile} = ${result.scores[profile]}`);
      }
    });

    it("keeps 1-2 low-trust answers below the enter score through the +0.5 allowance, even at a perfect signal", () => {
      // MY_IMPRESSION (S = 0.4) x prior R 0.70 = 0.28 per answer, each the strongest EVIDENCE_DRIVEN option.
      const w = computeAnswerEffectiveWeight({ sourceWeightS: 0.4, mrReliabilityR: 0.7, qualityMultiplierQ: 1, decayD: 1 });
      const one = scoreDoctorProfiles([answer("V1_Q1", "CLINICAL_FORMAL", { effectiveWeight: w })]);
      const two = scoreDoctorProfiles([
        answer("V1_Q1", "CLINICAL_FORMAL", { effectiveWeight: w }),
        answer("V4_Q1", "CLINICAL_PROOF", { effectiveWeight: w }),
      ]);
      assert.ok(one.scores.EVIDENCE_DRIVEN < 60, String(one.scores.EVIDENCE_DRIVEN));
      assert.ok(two.scores.EVIDENCE_DRIVEN < 60, String(two.scores.EVIDENCE_DRIVEN));
      assert.equal(one.scores.EVIDENCE_DRIVEN, 35.9, "0.28 / (0.28 + 0.5)");
      assert.equal(two.scores.EVIDENCE_DRIVEN, 52.8, "0.56 / (0.56 + 0.5)");
      assert.equal(two.primaryProfile, null);
    });

    it("counts a neutral answer against every profile that could have earned on that question", () => {
      const pointed = scoreDoctorProfiles([answer("V2_Q1", "VERY_HIGH_100_PLUS", { effectiveWeight: 1 })]);
      const neutral = scoreDoctorProfiles([
        answer("V2_Q1", "VERY_HIGH_100_PLUS", { effectiveWeight: 1 }),
        answer("V2_Q3", "EQUAL_MIX", { effectiveWeight: 1 }),
      ]);
      assert.equal(pointed.scores.HIGH_VOLUME_PRAGMATIST, 66.7, "1 / (1 + 0.5)");
      assert.equal(neutral.scores.HIGH_VOLUME_PRAGMATIST, 50, "1 / (1 + 0.5 x 1 + 0.5): MOSTLY_ACUTE could have earned 0.5");
      assert.equal(neutral.scores.PATIENT_OUTCOME_CENTRIC, 0);
    });

    it("ignores quarantined, Q = 0, NOT_OBSERVED and JUDGEMENT answers", () => {
      const ignored = [
        answer("V1_Q1", "RUSHED_TRANSACTIONAL", { isQuarantined: true }),
        answer("V1_Q2", "CLEAN_MINIMALIST", { qualityMultiplierQ: 0 }),
        answer("V1_Q3", NOT_OBSERVED_OPTION_CODE),
        answer("V5_Q5", "WARM_RECEPTIVE"),
        answer("V9_Q1", "EVIDENCE_DRIVEN"),
        answer("V2_Q1", "VERY_HIGH_100_PLUS", { effectiveWeight: 0 }),
      ];
      const result = scoreDoctorProfiles(ignored);
      assert.equal(result.effectiveAnswerCount, 0);
      assert.equal(result.dravyaStage, "UNAWARE");
      for (const profile of DOCTOR_PROFILES) assert.equal(result.scores[profile], 0, profile);
    });

    it("derives the Dravya stage and tier from prescription claims, chemist checks and practice volume", () => {
      const regular = [answer("V3_Q5", "YES_REGULARLY"), answer("V2_Q1", "HIGH_50_100")];
      const advocate = scoreDoctorProfiles(regular, null, { maxEvidenceLadder: 2, samplesGiven: false, latestRcpa: "REGULARLY", hasPob: false });
      assert.equal(advocate.dravyaStage, "ADVOCATE");
      assert.equal(advocate.tier, "A");

      const contradicted = scoreDoctorProfiles(regular, null, { maxEvidenceLadder: 2, samplesGiven: false, latestRcpa: "NOT_SEEN", hasPob: false });
      assert.equal(contradicted.dravyaStage, "AT_RISK");

      assert.equal(scoreDoctorProfiles([answer("V3_Q5", "USED_TO_STOPPED")]).dravyaStage, "AT_RISK");
      assert.equal(scoreDoctorProfiles([answer("V3_Q5", "YES_OCCASIONALLY")]).dravyaStage, "ADOPTING");
      const trialing = scoreDoctorProfiles([answer("V3_Q5", "NEVER_PRESCRIBED")], null, { maxEvidenceLadder: 1, samplesGiven: true, latestRcpa: null, hasPob: false });
      assert.equal(trialing.dravyaStage, "TRIALING");

      const quietClinic = scoreDoctorProfiles([answer("V2_Q1", "LOW_UNDER_20")]);
      assert.equal(quietClinic.tier, "C");
      assert.equal(scoreDoctorProfiles([]).tier, "B", "unknown volume is neutral");

      // The newest claim wins: a doctor who stopped, then restarted, is adopting again.
      const restarted = [answer("V3_Q5", "USED_TO_STOPPED", { ageDays: 60 }), answer("V9_Q3", "OCCASIONAL_PRESCRIBER", { ageDays: 1 })];
      assert.equal(scoreDoctorProfiles(restarted).dravyaStage, "ADOPTING");
    });
  });

  describe("signal matrix integrity", () => {
    it("maps every option of every OBSERVABLE / BEHAVIOUR question, and no JUDGEMENT question", () => {
      for (const question of QUESTION_BANK) {
        const entry = PROFILE_SIGNAL_MATRIX[question.code];
        if (question.category === "JUDGEMENT") {
          assert.equal(entry, undefined, `${question.code} is JUDGEMENT and must never move the profile`);
          continue;
        }
        assert.ok(entry, `${question.code} has no matrix entry`);
        for (const option of question.options) {
          if (option.code === NOT_OBSERVED_OPTION_CODE) continue;
          assert.ok(profileSignalsFor(question.code, option.code), `${question.code}.${option.code} has no signals`);
        }
        if (question.usesDynamicCompetitorPresets) assert.ok(profileSignalsFor(question.code, "PRESET:Dolo 650"));
      }
    });

    it("uses only the seven profiles with signals in (0, 1], and every profile has a guide", () => {
      for (const [questionCode, options] of Object.entries(PROFILE_SIGNAL_MATRIX)) {
        for (const [optionCode, signals] of Object.entries(options)) {
          for (const [profile, value] of Object.entries(signals)) {
            assert.ok((DOCTOR_PROFILES as readonly string[]).includes(profile), `${questionCode}.${optionCode}: ${profile}`);
            assert.ok(typeof value === "number" && value > 0 && value <= 1, `${questionCode}.${optionCode}: ${value}`);
          }
        }
      }
      assert.equal(DOCTOR_PROFILES.length, 7);
      for (const profile of DOCTOR_PROFILES) {
        const guide = DOCTOR_PROFILE_GUIDES[profile];
        assert.ok(guide.title.length > 0 && guide.pitchGuidance.length > 0 && guide.visit10Playbook.length > 0, profile);
      }
    });
  });
});
