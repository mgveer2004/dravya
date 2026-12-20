import {
  computeAnswerEffectiveWeight,
  computeMrReliabilityR,
  computeRecencyDecayD,
  CROSS_VISIT_CONFLICT_CODES,
  DOCTOR_PROFILES,
  MR_RELIABILITY_PRIOR,
  MR_RELIABILITY_WINDOW_DAYS,
  recencyHalfLifeDaysFor,
  scoreDoctorProfiles,
  type ChemistRcpaReading,
  type DoctorEvidenceSignals,
  type DoctorProfile,
  type DoctorProfileComputation,
  type MrReliabilityBreakdown,
  type MrReliabilitySignals,
  type WeightedAnswer,
} from "@dravya/shared";
import type { DbClient } from "../db/types.ts";

/**
 * Step 5A recompute engine. Runs as app_admin (post-commit, on behalf of a re-verified actor) and is the only writer
 * of mr_reliability_scores and doctor_profile_snapshots. Reads name their columns: app_admin holds column-level
 * SELECT on the visit execution tables and never sees private notes. Every function is idempotent.
 */

/** A doctor profile looks at its newest answers only; older ones have decayed to noise anyway. */
const DOCTOR_ANSWER_LIMIT = 500;
/** Non-answer evidence (ladder, samples, RCPA, POB) for tier and stage. */
const DOCTOR_EVIDENCE_DAYS = 180;
/** A chemist prescription check corroborates a doctor claim made within this many days of it. */
const CORROBORATION_DAYS = 30;
const MS_PER_DAY = 86_400_000;

/** One transaction per unit of work (production: an app_admin actor session). */
export type ScoringRunner = <T>(fn: (client: DbClient) => Promise<T>) => Promise<T>;

export type MrReliabilityResult = { mrId: string; reliabilityR: number; signals: MrReliabilitySignals; breakdown: MrReliabilityBreakdown };

type SignalRow = {
  total_visits: number;
  speed_taps: number;
  clones: number;
  contradictions: number;
  cv2: number;
  corroborated: number;
  pob_verified: number;
  joint_verified: number;
  joint_disputed: number;
  mock_gps: number;
  clock_tamper: number;
};

/**
 * Rolling 60-day evidence for one MR; see MrReliabilitySignals for what each count means. Bonuses (RCPA, POB, joint
 * VERIFIED) never count a quarantined visit; only ASM_DISPUTED is a joint penalty (ASM_AWAY_CONFIRMED,
 * SOLO_FALLBACK and EXPIRED_SOLO are neutral solo visits). Contradictions count CROSS_VISIT_CONFLICT codes only, so a
 * SOFT_NUDGE coaching code stored on conflict_codes never costs R. Like STAGE_OUT_OF_SEQUENCE, AD_HOC_REJECTED and
 * AD_HOC_INVALIDATED (0026) are no penalty: an ASM routing decision is not a data-integrity signal. Their quarantine
 * still keeps the visit out of every bonus here and out of doctor scoring and contradiction history.
 */
async function readMrSignals(db: DbClient, mrId: string): Promise<MrReliabilitySignals> {
  const { rows } = await db.query<SignalRow>(
    `WITH logs AS (
       SELECT id, outcome, quarantine_reasons, is_quarantined, quality_multiplier_q, dispensing_pob_amount_inr, asm_verified_status
       FROM public.doctor_visit_logs
       WHERE mr_id = $1 AND created_at >= now() - make_interval(days => $2::int)
     ), audits AS (
       SELECT outcome, quarantine_reasons, is_quarantined, quality_multiplier_q, pob_amount_inr, pob_attributed_doctor_ids
       FROM public.chemist_visit_audits
       WHERE mr_id = $1 AND created_at >= now() - make_interval(days => $2::int)
     ), answers AS (
       SELECT visit_log_id, doctor_id, question_code, option_code, is_quarantined, quality_multiplier_q, conflict_codes, created_at
       FROM public.doctor_visit_answers
       WHERE mr_id = $1 AND created_at >= now() - make_interval(days => $2::int)
     )
     SELECT
       ((SELECT count(*) FROM logs WHERE outcome = 'MET' AND NOT (quarantine_reasons ? 'MOCK_GPS_DETECTED'))
         + (SELECT count(*) FROM audits WHERE outcome = 'MET' AND NOT (quarantine_reasons ? 'MOCK_GPS_DETECTED')))::int AS total_visits,
       ((SELECT count(*) FROM logs WHERE quarantine_reasons ? 'AQ_3_SPEED_ENTRY')
         + (SELECT count(*) FROM audits WHERE quarantine_reasons ? 'AQ_3_SPEED_ENTRY'))::int AS speed_taps,
       (SELECT count(*) FROM logs WHERE quarantine_reasons ? 'AQ_1_CLONED_ANSWERS')::int AS clones,
       (SELECT count(*) FROM logs AS l
        WHERE EXISTS (SELECT 1 FROM answers AS x WHERE x.visit_log_id = l.id AND x.conflict_codes ?| $4::text[]))::int AS contradictions,
       (SELECT count(*) FROM answers WHERE conflict_codes ? 'CV_2_CHEMIST_CONTRADICTION')::int AS cv2,
       (SELECT count(*) FROM answers AS x
        WHERE NOT x.is_quarantined AND x.quality_multiplier_q > 0
          AND NOT EXISTS (SELECT 1 FROM public.doctor_visit_logs AS q WHERE q.id = x.visit_log_id AND q.is_quarantined)
          AND ((x.question_code = 'V3_Q5' AND x.option_code IN ('YES_REGULARLY', 'YES_OCCASIONALLY'))
               OR (x.question_code = 'V9_Q3' AND x.option_code IN ('REGULAR_PRESCRIBER', 'OCCASIONAL_PRESCRIBER')))
          AND EXISTS (
            SELECT 1
            FROM public.chemist_doctor_rcpa AS r
            JOIN public.chemist_visit_audits AS a ON a.id = r.chemist_audit_id
            WHERE r.doctor_id = x.doctor_id
              AND a.outcome = 'MET' AND NOT a.is_quarantined AND a.quality_multiplier_q >= 1
              AND a.created_at BETWEEN x.created_at - make_interval(days => $3::int) AND x.created_at + make_interval(days => $3::int)
              AND (r.writes_dravya = 'REGULARLY'
                   OR (r.writes_dravya = 'SOMETIMES' AND x.option_code IN ('YES_OCCASIONALLY', 'OCCASIONAL_PRESCRIBER')))
          ))::int AS corroborated,
       ((SELECT count(*) FROM audits
         WHERE outcome = 'MET' AND NOT is_quarantined AND quality_multiplier_q >= 1
           AND coalesce(pob_amount_inr, 0) > 0 AND jsonb_array_length(pob_attributed_doctor_ids) > 0)
         + (SELECT count(*) FROM logs AS l
            WHERE l.outcome = 'MET' AND NOT l.is_quarantined AND l.quality_multiplier_q >= 1
              AND coalesce(l.dispensing_pob_amount_inr, 0) > 0
              AND EXISTS (SELECT 1 FROM public.chemist_shelf_stocks AS s WHERE s.doctor_visit_log_id = l.id)))::int AS pob_verified,
       (SELECT count(*) FROM logs WHERE asm_verified_status = 'VERIFIED' AND NOT is_quarantined)::int AS joint_verified,
       (SELECT count(*) FROM logs WHERE asm_verified_status = 'ASM_DISPUTED')::int AS joint_disputed,
       ((SELECT count(*) FROM logs WHERE quarantine_reasons ? 'MOCK_GPS_DETECTED')
         + (SELECT count(*) FROM audits WHERE quarantine_reasons ? 'MOCK_GPS_DETECTED'))::int AS mock_gps,
       ((SELECT count(*) FROM logs
         WHERE quarantine_reasons ? 'CLOCK_SKEW_FUTURE' OR quarantine_reasons ? 'CLOCK_NEGATIVE_DURATION')
         + (SELECT count(*) FROM audits
            WHERE quarantine_reasons ? 'CLOCK_SKEW_FUTURE' OR quarantine_reasons ? 'CLOCK_NEGATIVE_DURATION'))::int AS clock_tamper`,
    [mrId, MR_RELIABILITY_WINDOW_DAYS, CORROBORATION_DAYS, CROSS_VISIT_CONFLICT_CODES],
  );
  const row = rows[0];
  return {
    totalVisitsEvaluated: row?.total_visits ?? 0,
    speedTapCount: row?.speed_taps ?? 0,
    cloneCount: row?.clones ?? 0,
    contradictionCount: row?.contradictions ?? 0,
    cv2MismatchCount: row?.cv2 ?? 0,
    chemistCorroboratedCount: row?.corroborated ?? 0,
    pobVerifiedCount: row?.pob_verified ?? 0,
    jointVerifiedCount: row?.joint_verified ?? 0,
    jointDisputedCount: row?.joint_disputed ?? 0,
    mockGpsCount: row?.mock_gps ?? 0,
    clockTamperCount: row?.clock_tamper ?? 0,
  };
}

/** Recomputes and stores R for one MR from the rolling 60-day window. */
export async function recomputeMrReliability(db: DbClient, mrId: string): Promise<MrReliabilityResult> {
  const signals = await readMrSignals(db, mrId);
  const { reliabilityR, breakdown } = computeMrReliabilityR(signals);
  await db.query(
    `INSERT INTO public.mr_reliability_scores
       (mr_id, reliability_r, total_visits_evaluated, speed_tap_count, clone_count, contradiction_count, cv2_mismatch_count,
        chemist_corroborated_count, joint_verified_count, joint_disputed_count, breakdown_json, computed_at)
     VALUES ($1::uuid, $2::numeric, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, now())
     ON CONFLICT (mr_id) DO UPDATE SET
       reliability_r = EXCLUDED.reliability_r,
       total_visits_evaluated = EXCLUDED.total_visits_evaluated,
       speed_tap_count = EXCLUDED.speed_tap_count,
       clone_count = EXCLUDED.clone_count,
       contradiction_count = EXCLUDED.contradiction_count,
       cv2_mismatch_count = EXCLUDED.cv2_mismatch_count,
       chemist_corroborated_count = EXCLUDED.chemist_corroborated_count,
       joint_verified_count = EXCLUDED.joint_verified_count,
       joint_disputed_count = EXCLUDED.joint_disputed_count,
       breakdown_json = EXCLUDED.breakdown_json,
       computed_at = EXCLUDED.computed_at`,
    [
      mrId, reliabilityR.toFixed(3), signals.totalVisitsEvaluated, signals.speedTapCount, signals.cloneCount,
      signals.contradictionCount, signals.cv2MismatchCount, signals.chemistCorroboratedCount, signals.jointVerifiedCount,
      signals.jointDisputedCount,
      JSON.stringify({
        ...breakdown,
        pobVerifiedCount: signals.pobVerifiedCount,
        mockGpsCount: signals.mockGpsCount,
        clockTamperCount: signals.clockTamperCount,
      }),
    ],
  );
  return { mrId, reliabilityR, signals, breakdown };
}

type AnswerRow = {
  question_code: string;
  option_code: string;
  source_weight_s: string;
  quality_multiplier_q: string;
  reliability_r: string;
  captured_ms: number;
};

/** The doctor's clean answers (not quarantined, Q > 0, observed), newest first, each with its MR's current R. */
async function readWeightedAnswers(db: DbClient, doctorId: string, now: number): Promise<WeightedAnswer[]> {
  const { rows } = await db.query<AnswerRow>(
    `SELECT x.question_code, x.option_code, x.source_weight_s::text AS source_weight_s,
            x.quality_multiplier_q::text AS quality_multiplier_q,
            coalesce(r.reliability_r, $3::numeric)::text AS reliability_r,
            (extract(epoch FROM coalesce(l.form_submitted_at, x.created_at)) * 1000)::float8 AS captured_ms
     FROM public.doctor_visit_answers AS x
     JOIN public.doctor_visit_logs AS l ON l.id = x.visit_log_id
     LEFT JOIN public.mr_reliability_scores AS r ON r.mr_id = x.mr_id
     WHERE x.doctor_id = $1 AND NOT x.is_quarantined AND x.quality_multiplier_q > 0
       AND NOT l.is_quarantined AND x.option_code <> 'NOT_OBSERVED'
     ORDER BY x.created_at DESC
     LIMIT $2`,
    [doctorId, DOCTOR_ANSWER_LIMIT, MR_RELIABILITY_PRIOR.toFixed(3)],
  );
  return rows.map((row) => {
    const ageDays = Math.max(0, (now - Number(row.captured_ms)) / MS_PER_DAY);
    const qualityMultiplierQ = Number(row.quality_multiplier_q);
    return {
      questionCode: row.question_code,
      optionCode: row.option_code,
      ageDays,
      qualityMultiplierQ,
      isQuarantined: false,
      effectiveWeight: computeAnswerEffectiveWeight({
        sourceWeightS: Number(row.source_weight_s),
        mrReliabilityR: Number(row.reliability_r),
        qualityMultiplierQ,
        decayD: computeRecencyDecayD(ageDays, recencyHalfLifeDaysFor(row.question_code)),
      }),
    };
  });
}

type EvidenceRow = { max_ladder: number | null; samples: boolean; latest_rcpa: string | null; has_pob: boolean };

async function readDoctorEvidence(db: DbClient, doctorId: string): Promise<DoctorEvidenceSignals> {
  const { rows } = await db.query<EvidenceRow>(
    `WITH logs AS (
       SELECT evidence_ladder, samples_given, dispensing_pob_amount_inr
       FROM public.doctor_visit_logs
       WHERE doctor_id = $1 AND outcome = 'MET' AND NOT is_quarantined AND quality_multiplier_q > 0
         AND created_at >= now() - make_interval(days => $2::int)
     )
     SELECT (SELECT max(evidence_ladder) FROM logs) AS max_ladder,
            EXISTS (SELECT 1 FROM logs WHERE jsonb_array_length(samples_given) > 0) AS samples,
            (SELECT r.writes_dravya
             FROM public.chemist_doctor_rcpa AS r
             JOIN public.chemist_visit_audits AS a ON a.id = r.chemist_audit_id
             WHERE r.doctor_id = $1 AND r.writes_dravya <> 'DONT_KNOW'
               AND NOT a.is_quarantined AND a.quality_multiplier_q > 0
               AND a.created_at >= now() - make_interval(days => $2::int)
             ORDER BY a.created_at DESC, r.id
             LIMIT 1) AS latest_rcpa,
            (EXISTS (SELECT 1 FROM logs WHERE coalesce(dispensing_pob_amount_inr, 0) > 0)
             OR EXISTS (SELECT 1 FROM public.chemist_visit_audits AS a
                        WHERE a.pob_attributed_doctor_ids ? $1::text AND coalesce(a.pob_amount_inr, 0) > 0
                          AND NOT a.is_quarantined AND a.quality_multiplier_q > 0
                          AND a.created_at >= now() - make_interval(days => $2::int))) AS has_pob`,
    [doctorId, DOCTOR_EVIDENCE_DAYS],
  );
  const row = rows[0];
  return {
    maxEvidenceLadder: row?.max_ladder ?? null,
    samplesGiven: row?.samples ?? false,
    latestRcpa: (row?.latest_rcpa ?? null) as ChemistRcpaReading | null,
    hasPob: row?.has_pob ?? false,
  };
}

const asProfile = (value: string | null | undefined): DoctorProfile | null =>
  value !== null && value !== undefined && (DOCTOR_PROFILES as readonly string[]).includes(value) ? (value as DoctorProfile) : null;

/**
 * Recomputes one doctor's profile from every clean answer (w = S x R x Q x D) against the stored snapshot (locked,
 * so concurrent recomputes cannot both apply hysteresis to the same previous primary) and upserts the snapshot.
 * The doctors summary columns follow by trigger.
 */
export async function recomputeDoctorProfile(db: DbClient, doctorId: string, now: number = Date.now()): Promise<DoctorProfileComputation> {
  const { rows: previous } = await db.query<{ primary_profile: string | null }>(
    "SELECT primary_profile FROM public.doctor_profile_snapshots WHERE doctor_id = $1 FOR UPDATE",
    [doctorId],
  );
  const answers = await readWeightedAnswers(db, doctorId, now);
  const evidence = await readDoctorEvidence(db, doctorId);
  const result = scoreDoctorProfiles(answers, { primaryProfile: asProfile(previous[0]?.primary_profile) }, evidence);

  await db.query(
    `INSERT INTO public.doctor_profile_snapshots
       (doctor_id, primary_profile, secondary_profile, confidence, hysteresis_state, profile_scores_json, tier, dravya_stage,
        effective_answer_count, distinct_stage_count, total_effective_weight, computed_at)
     VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11::numeric, now())
     ON CONFLICT (doctor_id) DO UPDATE SET
       primary_profile = EXCLUDED.primary_profile,
       secondary_profile = EXCLUDED.secondary_profile,
       confidence = EXCLUDED.confidence,
       hysteresis_state = EXCLUDED.hysteresis_state,
       profile_scores_json = EXCLUDED.profile_scores_json,
       tier = EXCLUDED.tier,
       dravya_stage = EXCLUDED.dravya_stage,
       effective_answer_count = EXCLUDED.effective_answer_count,
       distinct_stage_count = EXCLUDED.distinct_stage_count,
       total_effective_weight = EXCLUDED.total_effective_weight,
       computed_at = EXCLUDED.computed_at`,
    [
      doctorId, result.primaryProfile, result.secondaryProfile, result.confidence, result.hysteresisState,
      JSON.stringify(result.scores), result.tier, result.dravyaStage, result.effectiveAnswerCount, result.distinctStageCount,
      Math.min(result.totalEffectiveWeight, 99_999.999).toFixed(3),
    ],
  );
  return result;
}

/**
 * Full rebuild: every MR with recent evidence (or an existing score) first, so doctor weights use fresh R values,
 * then every doctor with a visit log. One transaction per unit keeps locks short and one failure isolated.
 */
export async function recomputeAllScores(run: ScoringRunner): Promise<{ mrsRecomputed: number; doctorsRecomputed: number }> {
  const mrIds = await run(async (db) => {
    const { rows } = await db.query<{ mr_id: string }>(
      `SELECT mr_id FROM public.doctor_visit_logs WHERE created_at >= now() - make_interval(days => $1::int)
       UNION SELECT mr_id FROM public.chemist_visit_audits WHERE created_at >= now() - make_interval(days => $1::int)
       UNION SELECT mr_id FROM public.mr_reliability_scores
       ORDER BY 1`,
      [MR_RELIABILITY_WINDOW_DAYS],
    );
    return rows.map((r) => r.mr_id);
  });
  for (const mrId of mrIds) await run((db) => recomputeMrReliability(db, mrId));

  const doctorIds = await run(async (db) => {
    const { rows } = await db.query<{ doctor_id: string }>(
      "SELECT DISTINCT doctor_id FROM public.doctor_visit_logs ORDER BY doctor_id",
    );
    return rows.map((r) => r.doctor_id);
  });
  for (const doctorId of doctorIds) await run((db) => recomputeDoctorProfile(db, doctorId));
  return { mrsRecomputed: mrIds.length, doctorsRecomputed: doctorIds.length };
}
