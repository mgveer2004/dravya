import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeAnswerEffectiveWeight,
  computeRecencyDecayD,
  DOCTOR_PROFILES,
  getQuestionByCode,
  PROFILE_SIGNAL_MATRIX,
  profileSignalsFor,
  QUESTION_BANK,
  QUESTION_SOURCE_WEIGHTS,
  rankProfiles,
  recencyHalfLifeDaysFor,
  scoreDoctorProfiles,
  type DoctorProfile,
  type DoctorProfileComputation,
  type WeightedAnswer,
} from "@dravya/shared";

/**
 * Step 5A calibration: realistic 9-visit doctor histories run through the pure scorer exactly as the recompute engine
 * does after every visit (w = S x R x Q x D, hysteresis against the previous primary).
 */

const MR_R = 0.75;
const VISIT_CADENCE_DAYS = 14;

/** Chemist-sourced questions carry CHEMIST_STAFF (0.7), observed facts SAW_MYSELF (0.9), behaviour DOCTOR_SAID (0.8). */
const CHEMIST_SOURCED: ReadonlySet<string> = new Set(["V2_Q4", "V3_Q1", "V3_Q2", "V5_Q2", "V6_Q4"]);
function sourceWeightFor(questionCode: string): number {
  if (CHEMIST_SOURCED.has(questionCode)) return QUESTION_SOURCE_WEIGHTS.CHEMIST_STAFF;
  return getQuestionByCode(questionCode)?.category === "OBSERVABLE" ? QUESTION_SOURCE_WEIGHTS.SAW_MYSELF : QUESTION_SOURCE_WEIGHTS.DOCTOR_SAID;
}

/** Nine visits, five option codes each (Q1..Q5 of that stage; JUDGEMENT answers ride along and are ignored). */
type VisitAnswers = readonly [string, string, string, string, string];
type Persona = { expected: DoctorProfile; visits: readonly VisitAnswers[] };

const codeOf = (stage: number, order: number) => `V${stage}_Q${order}`;

/** Every answer of visits 1..upTo as it looks at the time of visit `upTo` (visits every two weeks). */
function weightedHistory(visits: readonly VisitAnswers[], upTo: number, overrides: ReadonlyMap<number, number> = new Map()): WeightedAnswer[] {
  const answers: WeightedAnswer[] = [];
  for (let stage = 1; stage <= upTo; stage++) {
    const ageDays = (upTo - stage) * VISIT_CADENCE_DAYS;
    visits[stage - 1]!.forEach((optionCode, index) => {
      const questionCode = codeOf(stage, index + 1);
      answers.push({
        questionCode,
        optionCode,
        ageDays,
        qualityMultiplierQ: 1,
        effectiveWeight: computeAnswerEffectiveWeight({
          sourceWeightS: overrides.get(stage) ?? sourceWeightFor(questionCode),
          mrReliabilityR: MR_R,
          qualityMultiplierQ: 1,
          decayD: computeRecencyDecayD(ageDays, recencyHalfLifeDaysFor(questionCode)),
        }),
      });
    });
  }
  return answers;
}

/** The recompute after each visit, carrying the stored primary forward like doctor_profile_snapshots does. */
function simulate(visits: readonly VisitAnswers[]): DoctorProfileComputation[] {
  const results: DoctorProfileComputation[] = [];
  let previous: DoctorProfile | null = null;
  for (let upTo = 1; upTo <= visits.length; upTo++) {
    const result = scoreDoctorProfiles(weightedHistory(visits, upTo), { primaryProfile: previous });
    results.push(result);
    previous = result.primaryProfile;
  }
  return results;
}

/** Share of the persona-relevant profiling questions (some option signals the profile) answered on-persona. */
function matchRatio(persona: Persona): number {
  let relevant = 0;
  let matched = 0;
  persona.visits.forEach((answers, stageIndex) => {
    answers.forEach((optionCode, index) => {
      const questionCode = codeOf(stageIndex + 1, index + 1);
      const options = PROFILE_SIGNAL_MATRIX[questionCode];
      if (!options || !Object.values(options).some((signals) => (signals[persona.expected] ?? 0) > 0)) return;
      relevant++;
      if ((profileSignalsFor(questionCode, optionCode)?.[persona.expected] ?? 0) > 0) matched++;
    });
  });
  return matched / relevant;
}

const leadOf = (result: DoctorProfileComputation, profile: DoctorProfile) => {
  const runnerUp = rankProfiles(result.scores).find((p) => p !== profile)!;
  return { runnerUp, lead: Math.round((result.scores[profile] - result.scores[runnerUp]) * 10) / 10 };
};

/* -------------------------------------------------------------------------- */
/* The seven personas                                                         */
/* -------------------------------------------------------------------------- */

const PERSONAS: readonly Persona[] = [
  {
    expected: "EVIDENCE_DRIVEN",
    visits: [
      ["CLINICAL_FORMAL", "ACADEMIC_MATERIAL", "MANAGED_ACCESSIBLE", "EMPATHETIC_COMFORTING", "ACTIVELY_ENGAGED"],
      ["MODERATE_20_50", "GENERAL_MIXED", "EQUAL_MIX", "MULTIPLE_LOCAL_CHEMISTS", "SELECTIVE"],
      ["PRESET:Dolo 650", "MIX_BRANDED_AFFORDABLE", "ROTATES_2_3_BRANDS", "MODERATE_ACTIVITY", "YES_OCCASIONALLY"],
      ["CLINICAL_PROOF", "READ_CLINICAL_DATA", "ONE_TO_THREE_MIN", "DEEP_CLINICAL", "PUSHES_BACK_CHALLENGES"],
      ["MODERATE", "NO_ISSUES", "SIDE_EFFECTS", "NEEDS_MORE_PROOF", "NEUTRAL_POLITE"],
      ["NEUTRAL_AVERAGE", "SIDE_EFFECT_REPORTED", "STEADY_YEAR_ROUND", "PARTIALLY_STOCKED", "NEEDS_STRONGER_PROOF"],
      ["NON_RESPONDING_PATIENTS", "PROVEN_RESULTS", "LIKES_DIRECT_COMPARISONS", "HESITANT_NO_FIRM_YES", "MEDIUM"],
      ["EMAIL_ONLY", "CLINICAL_UPDATES", "CHRONIC_CARE", "STEADY_SAME", "GOOD_PROFESSIONAL"],
      ["TIER_B", "CLINICAL_PROOF", "PROSPECT_NOT_PRESCRIBING", "MONTHLY", "WIN_FIRST_TRIAL"],
    ],
  },
  {
    expected: "HIGH_VOLUME_PRAGMATIST",
    visits: [
      ["RUSHED_TRANSACTIONAL", "COMPETITOR_ITEMS", "HIGH_FRICTION", "FAST_CLINICAL", "RUSHED_RESTLESS"],
      ["VERY_HIGH_100_PLUS", "GENERAL_MIXED", "MOSTLY_ACUTE", "MULTIPLE_LOCAL_CHEMISTS", "FLEXIBLE"],
      ["PRESET:Dolo 650", "MIX_BRANDED_AFFORDABLE", "ROTATES_2_3_BRANDS", "VERY_CROWDED", "YES_OCCASIONALLY"],
      ["PEER_INFLUENCE", "QUICK_VERBAL_SUMMARY", "UNDER_30_SEC", "DOES_NOT_ASK", "POLITELY_NODS"],
      ["MODERATE", "NO_ISSUES", "WEAK_SLOW_RESULTS", "AVAILABILITY_DOUBT", "NEUTRAL_POLITE"],
      ["NEUTRAL_AVERAGE", "NO_ISSUE", "MONSOON", "PROPERLY_STOCKED", "READY_TO_TRY"],
      ["MILD_ROUTINE_CASES", "ALWAYS_AVAILABLE", "NO_STRONG_PREFERENCE", "HESITANT_NO_FIRM_YES", "MEDIUM"],
      ["PHONE_OR_SMS", "PRODUCT_STOCK_UPDATES", "GENERAL_WELLNESS", "STEADY_SAME", "GOOD_PROFESSIONAL"],
      ["TIER_A", "PATIENT_COMFORT_STOCK", "OCCASIONAL_PRESCRIBER", "WEEKLY", "OCCASIONAL_TO_REGULAR"],
    ],
  },
  {
    expected: "BRAND_LOYAL_TRADITIONALIST",
    visits: [
      ["CLINICAL_FORMAL", "COMPETITOR_ITEMS", "HIGH_FRICTION", "AUTHORITATIVE_STRICT", "PASSIVE_POLITE"],
      ["MODERATE_20_50", "GERIATRIC", "MOSTLY_CHRONIC", "ATTACHED_SINGLE_CHEMIST", "VERY_LOYAL"],
      ["PRESET:Dolo 650", "STRICTLY_BIG_BRANDS", "LOCKED_IN", "MODERATE_ACTIVITY", "NEVER_PRESCRIBED"],
      ["BRAND_TRUST", "HEAR_PEER_EXPERIENCES", "ONE_TO_THREE_MIN", "DOES_NOT_ASK", "POLITELY_NODS"],
      ["LOW", "NO_ISSUES", "NO_COMPLAINT", "PURE_HABIT", "HESITANT_DELAYING"],
      ["NOT_USED_YET", "NO_ISSUE", "WINTER", "NOT_STOCKED_YET", "NEEDS_STRONGER_PROOF"],
      ["MILD_ROUTINE_CASES", "PATIENT_FAMILIARITY", "NO_STRONG_PREFERENCE", "HESITANT_NO_FIRM_YES", "LOW"],
      ["IN_PERSON_ONLY", "CME_INVITES", "RESPIRATORY_ALLERGY", "STEADY_SAME", "FORMAL_DISTANT"],
      ["TIER_B", "PEER_INFLUENCE", "PROSPECT_NOT_PRESCRIBING", "MONTHLY", "WIN_FIRST_TRIAL"],
    ],
  },
  {
    expected: "PRICE_VALUE_FOCUSED",
    visits: [
      ["WARM_CONVERSATIONAL", "CLEAN_MINIMALIST", "MANAGED_ACCESSIBLE", "EMPATHETIC_COMFORTING", "PASSIVE_POLITE"],
      ["MODERATE_20_50", "GENERAL_MIXED", "MOSTLY_ACUTE", "ATTACHED_SINGLE_CHEMIST", "SELECTIVE"],
      ["NO_SINGLE_MAIN_BRAND", "MOSTLY_GENERICS", "ROTATES_2_3_BRANDS", "MODERATE_ACTIVITY", "NEVER_PRESCRIBED"],
      ["PATIENT_AFFORDABILITY", "TRY_SAMPLES_FIRST", "ONE_TO_THREE_MIN", "COMMERCIAL_PRICE", "POLITELY_NODS"],
      ["VERY_HIGH", "NO_ISSUES", "TOO_EXPENSIVE", "PRICE_CONCERN", "NEUTRAL_POLITE"],
      ["NEUTRAL_AVERAGE", "PRICE_AVAILABILITY", "SUMMER", "PARTIALLY_STOCKED", "READY_TO_TRY"],
      ["BUDGET_CONSCIOUS_PATIENTS", "PROVEN_RESULTS", "NO_STRONG_PREFERENCE", "HESITANT_NO_FIRM_YES", "MEDIUM"],
      ["WHATSAPP", "PRODUCT_STOCK_UPDATES", "GENERAL_WELLNESS", "STEADY_SAME", "GOOD_PROFESSIONAL"],
      ["TIER_B", "PATIENT_AFFORDABILITY", "OCCASIONAL_PRESCRIBER", "MONTHLY", "OCCASIONAL_TO_REGULAR"],
    ],
  },
  {
    expected: "PATIENT_OUTCOME_CENTRIC",
    visits: [
      ["WARM_CONVERSATIONAL", "CLEAN_MINIMALIST", "MANAGED_ACCESSIBLE", "EMPATHETIC_COMFORTING", "ACTIVELY_ENGAGED"],
      ["HIGH_50_100", "GERIATRIC", "MOSTLY_CHRONIC", "ATTACHED_SINGLE_CHEMIST", "SELECTIVE"],
      ["PRESET:Dolo 650", "MIX_BRANDED_AFFORDABLE", "ROTATES_2_3_BRANDS", "MODERATE_ACTIVITY", "YES_OCCASIONALLY"],
      ["CLINICAL_PROOF", "TRY_SAMPLES_FIRST", "FIVE_PLUS_MIN", "PRACTICAL_PATIENT", "GENUINELY_INTERESTED"],
      ["LOW", "NO_ISSUES", "COMPLIANCE_ISSUES", "NO_CLEAR_DIFFERENCE", "NEUTRAL_POLITE"],
      ["POSITIVE", "TASTE_SIZE_DOSING", "MONSOON", "PROPERLY_STOCKED", "READY_TO_TRY"],
      ["NON_RESPONDING_PATIENTS", "TASTE_EASY_DOSING", "NO_STRONG_PREFERENCE", "HESITANT_NO_FIRM_YES", "MEDIUM"],
      ["PHONE_OR_SMS", "PATIENT_EDUCATION", "CHRONIC_CARE", "CLEARLY_WARMING_UP", "GOOD_PROFESSIONAL"],
      ["TIER_B", "PATIENT_COMFORT_STOCK", "OCCASIONAL_PRESCRIBER", "EVERY_2_WEEKS", "OCCASIONAL_TO_REGULAR"],
    ],
  },
  {
    expected: "EARLY_ADOPTER_TRIALIST",
    visits: [
      ["WARM_CONVERSATIONAL", "CLEAN_MINIMALIST", "EASY_ACCESS", "FAST_CLINICAL", "ACTIVELY_ENGAGED"],
      ["MODERATE_20_50", "GENERAL_MIXED", "EQUAL_MIX", "ONLINE_PHARMACIES", "VERY_OPEN"],
      ["NO_SINGLE_MAIN_BRAND", "MIX_BRANDED_AFFORDABLE", "SWITCHES_EASILY", "VERY_CROWDED", "YES_OCCASIONALLY"],
      ["CLINICAL_PROOF", "TRY_SAMPLES_FIRST", "ONE_TO_THREE_MIN", "DEEP_CLINICAL", "GENUINELY_INTERESTED"],
      ["MODERATE", "NO_ISSUES", "WEAK_SLOW_RESULTS", "NO_CLEAR_DIFFERENCE", "VERY_INTERESTED"],
      ["POSITIVE", "NO_ISSUE", "STEADY_YEAR_ROUND", "PARTIALLY_STOCKED", "READY_TO_TRY"],
      ["BRAND_NEW_PATIENTS", "PROVEN_RESULTS", "WANTS_UNIQUE_UPGRADES", "AGREES_READILY", "HIGH"],
      ["PHONE_OR_SMS", "CLINICAL_UPDATES", "GENERAL_WELLNESS", "CLEARLY_WARMING_UP", "GOOD_PROFESSIONAL"],
      ["TIER_A", "CLINICAL_PROOF", "OCCASIONAL_PRESCRIBER", "EVERY_2_WEEKS", "CROSS_SELL_SECOND_PRODUCT"],
    ],
  },
  {
    expected: "RELATIONSHIP_SERVICE_DRIVEN",
    visits: [
      ["WARM_CONVERSATIONAL", "CLEAN_MINIMALIST", "EASY_ACCESS", "EMPATHETIC_COMFORTING", "ACTIVELY_ENGAGED"],
      ["MODERATE_20_50", "GENERAL_MIXED", "EQUAL_MIX", "ATTACHED_SINGLE_CHEMIST", "FLEXIBLE"],
      ["PRESET:Dolo 650", "MIX_BRANDED_AFFORDABLE", "ROTATES_2_3_BRANDS", "VERY_CROWDED", "YES_REGULARLY"],
      ["PERSONAL_TRUST_MR", "TRY_SAMPLES_FIRST", "FIVE_PLUS_MIN", "PRACTICAL_PATIENT", "POLITELY_NODS"],
      ["MODERATE", "NO_ISSUES", "NO_COMPLAINT", "AVAILABILITY_DOUBT", "VERY_INTERESTED"],
      ["POSITIVE", "NO_ISSUE", "STEADY_YEAR_ROUND", "PROPERLY_STOCKED", "READY_TO_TRY"],
      ["MILD_ROUTINE_CASES", "BOND_WITH_COMPETITOR_MR", "DISLIKES_COMPETITOR_TALK", "ALREADY_PRESCRIBING", "HIGH"],
      ["WHATSAPP", "CME_INVITES", "GENERAL_WELLNESS", "CLEARLY_WARMING_UP", "STRONG_RECOGNIZES_NAME"],
      ["TIER_A", "TRUST_RELATIONSHIP", "REGULAR_PRESCRIBER", "WEEKLY", "LIGHT_MAINTENANCE"],
    ],
  },
];

describe("Step 5A signal matrix calibration (7 personas, Stages 1-9)", () => {
  it("no profile is starved: each is fed by >= 15 profiling questions across >= 8 of the 9 stages", (t) => {
    for (const profile of DOCTOR_PROFILES) {
      let questions = 0;
      let options = 0;
      const stages = new Set<number>();
      for (const question of QUESTION_BANK) {
        const signals = Object.values(PROFILE_SIGNAL_MATRIX[question.code] ?? {}).map((s) => s[profile] ?? 0);
        options += signals.filter((s) => s > 0).length;
        if (signals.some((s) => s > 0)) {
          questions++;
          stages.add(question.visitStage);
        }
      }
      t.diagnostic(`${profile}: ${questions} questions, ${options} options, stages ${[...stages].join("")}`);
      assert.ok(questions >= 15, `${profile}: ${questions} questions`);
      assert.ok(stages.size >= 8, `${profile}: stages ${[...stages].join("")}`);
    }
  });

  it("every persona answer is a real option of its question", () => {
    for (const persona of PERSONAS) {
      assert.equal(persona.visits.length, 9, persona.expected);
      persona.visits.forEach((answers, stageIndex) =>
        answers.forEach((optionCode, index) => {
          const question = QUESTION_BANK.find((q) => q.code === codeOf(stageIndex + 1, index + 1))!;
          const valid = question.options.some((o) => o.code === optionCode) || (question.usesDynamicCompetitorPresets && optionCode.startsWith("PRESET:"));
          assert.ok(valid, `${persona.expected} ${question.code}=${optionCode}`);
        }),
      );
    }
  });

  for (const persona of PERSONAS) {
    it(`${persona.expected}: locks cleanly by Visit 9 and never locks a wrong profile on the way`, (t) => {
      const ratio = matchRatio(persona);
      const results = simulate(persona.visits);
      const lockStage = results.findIndex((r) => r.primaryProfile === persona.expected) + 1;
      const establishedStage = results.findIndex((r) => r.confidence === "ESTABLISHED") + 1;
      const final = results[8]!;
      const { runnerUp, lead } = leadOf(final, persona.expected);
      t.diagnostic(
        `${persona.expected}: on-persona ${(ratio * 100).toFixed(0)}%, locks at Visit ${lockStage}, ESTABLISHED at Visit ` +
          `${establishedStage}, V9 ${final.scores[persona.expected]} vs ${runnerUp} ${final.scores[runnerUp]} (lead ${lead})`,
      );

      assert.ok(ratio >= 0.74 && ratio <= 0.81, `on-persona share ${ratio}`);
      assert.equal(final.primaryProfile, persona.expected, JSON.stringify(final.scores));
      assert.ok(final.scores[persona.expected] >= 60, JSON.stringify(final.scores));
      assert.ok(lead >= 15, `lead ${lead} over ${runnerUp}`);
      assert.equal(final.confidence, "ESTABLISHED");
      assert.ok(lockStage >= 2, "never from a single visit");
      for (const [i, r] of results.entries()) {
        assert.ok(r.primaryProfile === null || r.primaryProfile === persona.expected, `V${i + 1} locked ${r.primaryProfile}`);
        if (i + 1 >= lockStage) assert.equal(r.primaryProfile, persona.expected, `V${i + 1} dropped the lock`);
      }
    });
  }

  it("a fence-sitter whose answers spread evenly over all seven profiles never locks a primary", (t) => {
    // Each profiling question goes to the least-served profile it can signal (ties rotate), via that profile's
    // strongest option; questions no profile reads (and JUDGEMENT ones) take their first option.
    const pulls = new Map<DoctorProfile, number>(DOCTOR_PROFILES.map((p) => [p, 0]));
    let turn = 0;
    const visits = Array.from({ length: 9 }, (_, stageIndex) =>
      Array.from({ length: 5 }, (_, index) => {
        const question = QUESTION_BANK.find((q) => q.code === codeOf(stageIndex + 1, index + 1))!;
        const options = Object.entries(PROFILE_SIGNAL_MATRIX[question.code] ?? {}).filter(([code]) => code !== "PRESET");
        const strongest = (profile: DoctorProfile) => [...options].sort(([, a], [, b]) => (b[profile] ?? 0) - (a[profile] ?? 0))[0];
        const candidates = DOCTOR_PROFILES.filter((p) => (strongest(p)?.[1][p] ?? 0) > 0);
        if (candidates.length === 0) return question.options[0]!.code;
        const rotation = (p: DoctorProfile) => (DOCTOR_PROFILES.indexOf(p) - turn + DOCTOR_PROFILES.length) % DOCTOR_PROFILES.length;
        const profile = [...candidates].sort((a, b) => pulls.get(a)! - pulls.get(b)! || rotation(a) - rotation(b))[0]!;
        turn++;
        pulls.set(profile, pulls.get(profile)! + 1);
        return strongest(profile)![0];
      }),
    ) as unknown as VisitAnswers[];

    const counts = [...pulls.values()];
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 2, `uneven spread ${JSON.stringify(Object.fromEntries(pulls))}`);
    const results = simulate(visits);
    for (const [i, r] of results.entries()) {
      assert.equal(r.primaryProfile, null, `V${i + 1} falsely locked ${r.primaryProfile} ${JSON.stringify(r.scores)}`);
    }
    const final = results[8]!;
    t.diagnostic(`fence-sitter V9 scores ${JSON.stringify(final.scores)} (pulls ${JSON.stringify(Object.fromEntries(pulls))})`);
    assert.equal(final.confidence, "EMERGING", "plenty of data, just no clear profile");
    assert.ok(Math.max(...Object.values(final.scores)) < 60, JSON.stringify(final.scores));
  });

  it("a primary locked at Visit 5 survives one noisy, conflicting Visit 6", (t) => {
    // Visits 1-3 read as a mixed clinic; Visits 4-5 reveal an evidence-led doctor.
    const lateLocker: VisitAnswers[] = [
      ["CLINICAL_FORMAL", "CLEAN_MINIMALIST", "MANAGED_ACCESSIBLE", "EMPATHETIC_COMFORTING", "PASSIVE_POLITE"],
      ["MODERATE_20_50", "GENERAL_MIXED", "EQUAL_MIX", "MULTIPLE_LOCAL_CHEMISTS", "FLEXIBLE"],
      ["PRESET:Dolo 650", "MIX_BRANDED_AFFORDABLE", "ROTATES_2_3_BRANDS", "MODERATE_ACTIVITY", "YES_OCCASIONALLY"],
      ["CLINICAL_PROOF", "READ_CLINICAL_DATA", "FIVE_PLUS_MIN", "DEEP_CLINICAL", "PUSHES_BACK_CHALLENGES"],
      ["LOW", "NO_ISSUES", "SIDE_EFFECTS", "NEEDS_MORE_PROOF", "NEUTRAL_POLITE"],
      // The shock: every signalling answer points away from evidence (early-adopter / price).
      ["POSITIVE", "PRICE_AVAILABILITY", "MONSOON", "PROPERLY_STOCKED", "READY_TO_TRY"],
    ];
    const results = simulate(lateLocker);
    for (const [i, r] of results.slice(0, 4).entries()) assert.equal(r.primaryProfile, null, `V${i + 1} ${JSON.stringify(r.scores)}`);
    assert.equal(results[4]!.primaryProfile, "EVIDENCE_DRIVEN", JSON.stringify(results[4]!.scores));
    assert.equal(results[4]!.hysteresisState, "ENTERED");

    const shocked = results[5]!;
    t.diagnostic(`V5 ${JSON.stringify(results[4]!.scores)} -> V6 ${JSON.stringify(shocked.scores)}`);
    assert.ok(shocked.scores.EVIDENCE_DRIVEN < results[4]!.scores.EVIDENCE_DRIVEN, "the conflicting visit really moved the score");
    assert.equal(shocked.primaryProfile, "EVIDENCE_DRIVEN");
    assert.equal(shocked.hysteresisState, "RETAINED");
    const fresh = scoreDoctorProfiles(weightedHistory(lateLocker, 6), { primaryProfile: null });
    assert.notEqual(fresh.primaryProfile, "EVIDENCE_DRIVEN", "without hysteresis the same evidence would not (re-)enter: the keep rule held it");
  });
});
