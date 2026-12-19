import {
  COMPETITOR_PRESET_PREFIX,
  detectDoctorContradictions,
  isCompetitorPresetOptionCode,
  NOT_OBSERVED_OPTION_CODE,
  POST_HANDOVER_VISIT_STAGE,
  PROFILING_VISIT_STAGE_MAX,
  QUESTION_SOURCE_WEIGHTS,
  type DidNotMeetDetails,
  type DoctorVisitExecution,
} from "@dravya/shared";
import type { DbClient } from "../db/types.ts";
import {
  checkFormClock,
  CLOCK_TAMPER_Q,
  CONTRADICTION_Q_FACTOR,
  DOCTOR_SPEED_TAP_SECONDS,
  findCloneGroup,
  formDurationSec,
  ownRecentAnswers,
  type PriorAnswer,
  QUALITY_REASONS,
  type CloneAnswerSet,
  roundQ,
  SPEED_TAP_Q,
} from "./execution-gates.ts";
import { assertRouteDayProducts, insertShelfStocks, isJointVisitDay, type ExecutionCtx, type ExecutionVisit } from "./execution-store.ts";
import { FieldReject } from "./field-common.ts";
import { effectiveCompletedStage, isStageInSequence } from "./visit-stage.ts";

type DoctorFacts = { is_dispensing: boolean; completed_visit_stage: number; has_whatsapp: boolean };

async function loadDoctorFacts(client: DbClient, doctorId: string): Promise<DoctorFacts> {
  const { rows } = await client.query<DoctorFacts>(
    `SELECT is_dispensing, completed_visit_stage, nullif(btrim(whatsapp_number), '') IS NOT NULL AS has_whatsapp
     FROM public.doctors WHERE id = $1`,
    [doctorId],
  );
  const facts = rows[0];
  if (!facts) throw new FieldReject("NOT_FOUND");
  return facts;
}

const targetDoctorId = (visit: ExecutionVisit): string => {
  if (visit.target.target_type !== "DOCTOR" || visit.target.doctor_id === null) throw new FieldReject("VALIDATION_FAILED");
  return visit.target.doctor_id;
};

/**
 * V3_Q1 `PRESET:<brand>` answers must name a competitor preset of a catalog product usable on the route day
 * (case-insensitive); same product rule as assertRouteDayProducts.
 */
async function assertCompetitorPresets(client: DbClient, form: DoctorVisitExecution, planDate: string): Promise<void> {
  const brands = [
    ...new Set(
      form.answers
        .filter((a) => isCompetitorPresetOptionCode(a.optionCode))
        .map((a) => a.optionCode.slice(COMPETITOR_PRESET_PREFIX.length).trim().toLowerCase()),
    ),
  ];
  if (brands.length === 0) return;
  const { rows } = await client.query<{ n: number }>(
    `SELECT count(DISTINCT lower(btrim(c.brand)))::int AS n
     FROM public.products AS p
     CROSS JOIN LATERAL jsonb_array_elements_text(p.default_competitors) AS c(brand)
     WHERE (p.is_active OR p.updated_at >= ($2::date)::timestamp AT TIME ZONE 'Asia/Kolkata')
       AND lower(btrim(c.brand)) = ANY($1::text[])`,
    [brands, planDate],
  );
  if (rows[0]?.n !== brands.length) throw new FieldReject("VALIDATION_FAILED");
}

/**
 * AQ-1: the clone group (see findCloneGroup) among this MR's MET logs at the same stage submitted on the same IST
 * day. A log already quarantined for another reason (mock GPS, ASM dispute) is out: it is already at Q = 0 and
 * penalised on its own, and must not turn two honest look-alikes into a group.
 */
async function findClonedLogs(
  client: DbClient,
  input: { mrId: string; visitStage: number; submittedAt: string; answers: CloneAnswerSet },
): Promise<string[]> {
  const { rows } = await client.query<{ id: string; answers: CloneAnswerSet }>(
    `SELECT l.id,
            jsonb_object_agg(a.question_code, jsonb_build_object('optionCode', a.option_code, 'otherText', coalesce(a.other_text, ''))) AS answers
     FROM public.doctor_visit_logs AS l
     JOIN public.doctor_visit_answers AS a ON a.visit_log_id = l.id
     WHERE l.mr_id = $1 AND l.outcome = 'MET' AND l.visit_stage = $2
       AND (NOT l.is_quarantined OR l.quarantine_reasons ? $4::text)
       AND l.form_submitted_at >= (date_trunc('day', $3::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
       AND l.form_submitted_at < ((date_trunc('day', $3::timestamptz AT TIME ZONE 'Asia/Kolkata') + interval '1 day') AT TIME ZONE 'Asia/Kolkata')
     GROUP BY l.id`,
    [input.mrId, input.visitStage, input.submittedAt, QUALITY_REASONS.CLONED_ANSWERS],
  );
  return findCloneGroup(input.answers, rows);
}

async function quarantineClonedLogs(client: DbClient, logIds: readonly string[]): Promise<void> {
  if (logIds.length === 0) return;
  await client.query(
    `UPDATE public.doctor_visit_logs
     SET is_quarantined = true,
         quality_multiplier_q = 0,
         quarantine_reasons = CASE WHEN quarantine_reasons ? $2::text THEN quarantine_reasons
                                   ELSE quarantine_reasons || jsonb_build_array($2::text) END
     WHERE id = ANY($1::uuid[])`,
    [logIds, QUALITY_REASONS.CLONED_ANSWERS],
  );
  await client.query(
    "UPDATE public.doctor_visit_answers SET is_quarantined = true, quality_multiplier_q = 0 WHERE visit_log_id = ANY($1::uuid[])",
    [logIds],
  );
}

/**
 * Latest non-quarantined, observed answer per question from a visit that happened strictly before `occurredAt`, plus
 * whether any earlier POB or samples are on record. Answers are ordered by real visit time (the visit's occurred_at,
 * else the form submit time), so an offline visit that syncs late is never compared with a later one that synced
 * first. RLS hides another MR's logs and visits, so their answers fall back to the server insert time.
 * A quarantined log and a REJECTED / INVALIDATED ad-hoc visit are not history: they never feed a contradiction.
 */
async function loadDoctorHistory(
  client: DbClient,
  doctorId: string,
  occurredAt: string,
): Promise<{ answers: Record<string, PriorAnswer>; hasPobOrSamples: boolean }> {
  const { rows: answerRows } = await client.query<{ question_code: string; option_code: string; mr_id: string; answered_ms: number }>(
    `SELECT DISTINCT ON (x.question_code) x.question_code, x.option_code, x.mr_id,
            (extract(epoch FROM coalesce(v.occurred_at, l.form_submitted_at, x.created_at)) * 1000)::float8 AS answered_ms
     FROM public.doctor_visit_answers AS x
     LEFT JOIN public.doctor_visit_logs AS l ON l.id = x.visit_log_id
     LEFT JOIN public.visits AS v ON v.route_stop_target_id = l.route_target_id
     WHERE x.doctor_id = $1 AND NOT x.is_quarantined AND x.option_code <> $2
       AND l.is_quarantined IS NOT TRUE
       AND (v.deviation_status IS NULL OR v.deviation_status::text NOT IN ('REJECTED', 'INVALIDATED'))
       AND coalesce(v.occurred_at, l.form_submitted_at, x.created_at) < $3::timestamptz
     ORDER BY x.question_code, answered_ms DESC, x.id DESC`,
    [doctorId, NOT_OBSERVED_OPTION_CODE, occurredAt],
  );
  const { rows } = await client.query<{ has: boolean }>(
    `SELECT EXISTS (
              SELECT 1 FROM public.doctor_visit_logs AS l
              LEFT JOIN public.visits AS v ON v.route_stop_target_id = l.route_target_id
              WHERE l.doctor_id = $1 AND NOT l.is_quarantined
                AND (v.deviation_status IS NULL OR v.deviation_status::text NOT IN ('REJECTED', 'INVALIDATED'))
                AND (coalesce(l.dispensing_pob_amount_inr, 0) > 0 OR jsonb_array_length(l.samples_given) > 0)
            )
         OR EXISTS (SELECT 1 FROM public.chemist_visit_audits AS c WHERE c.pob_attributed_doctor_ids ? $1::text) AS has`,
    [doctorId],
  );
  return {
    answers: Object.fromEntries(
      answerRows.map((r) => [r.question_code, { optionCode: r.option_code, mrId: r.mr_id, answeredAtMs: Number(r.answered_ms) }]),
    ),
    hasPobOrSamples: rows[0]?.has === true,
  };
}

/**
 * A met doctor visit with its Step 4.5 form. Gates lower Q and record reasons; they never reject the visit, and none of
 * them is ever reported back to the device. The stage itself is advanced by the 0018 AFTER INSERT trigger, which
 * skips quarantined logs and a disputed Visit 9. The trigger fires only at insert, so the earlier members of an AQ-1
 * group keep the stage they reached; only the form that completes the group stays at its stage.
 * A form that skips a stage (or reaches Visit 10 before the handover) is kept but quarantined as
 * STAGE_OUT_OF_SEQUENCE: the visit, its target and the KPI stand, while the stage and the profile never move.
 */
export async function recordDoctorVisit(ctx: ExecutionCtx, visit: ExecutionVisit, form: DoctorVisitExecution): Promise<void> {
  const { client } = ctx;
  const doctorId = targetDoctorId(visit);
  const facts = await loadDoctorFacts(client, doctorId);

  // Single-source Point of Business: only a Dispensing Doctor carries clinic stock or a doctor POB amount.
  const clinicStock = form.dispensingClinicStock ?? [];
  if (!facts.is_dispensing && (form.dispensingPobAmountInr !== undefined || clinicStock.length > 0)) {
    throw new FieldReject("VALIDATION_FAILED");
  }
  await assertRouteDayProducts(
    client,
    [...form.productsDetailedIds, ...form.samplesGiven.map((s) => s.productId), ...clinicStock.map((s) => s.productId)],
    visit.target.plan_date,
  );
  await assertCompetitorPresets(client, form, visit.target.plan_date);

  const whatsappAnswer = form.answers.find((a) => a.questionCode === "V8_Q1" && a.optionCode === "WHATSAPP");
  let hasWhatsapp = facts.has_whatsapp;
  if (whatsappAnswer?.capturedWhatsappNumber !== undefined && !hasWhatsapp) {
    await client.query(
      "UPDATE public.doctors SET whatsapp_number = $2 WHERE id = $1 AND nullif(btrim(whatsapp_number), '') IS NULL",
      [doctorId, whatsappAnswer.capturedWhatsappNumber],
    );
    hasWhatsapp = true;
  }

  const durationSec = formDurationSec(form);
  const clock = checkFormClock(form, Date.now());
  const reasons: string[] = [];
  let logQ = 1;
  const profiling = form.visitStage <= PROFILING_VISIT_STAGE_MAX;

  // Clock guard: a form stamped in the future or submitted before it was opened is impossible on an honest clock.
  // A negative duration is stored as 0 and replaces AQ-3 (its real length is unknown).
  if (clock.futureDated) reasons.push(QUALITY_REASONS.CLOCK_SKEW_FUTURE);
  if (clock.negativeDuration) reasons.push(QUALITY_REASONS.CLOCK_NEGATIVE_DURATION);
  if (clock.futureDated || clock.negativeDuration) logQ = Math.min(logQ, CLOCK_TAMPER_Q);

  // Gate 1 (AQ-3): a profiling form filled in under DOCTOR_SPEED_TAP_SECONDS.
  if (profiling && !clock.negativeDuration && durationSec < DOCTOR_SPEED_TAP_SECONDS) {
    logQ = Math.min(logQ, SPEED_TAP_Q);
    reasons.push(QUALITY_REASONS.SPEED_ENTRY);
  }

  const outOfSequence = !isStageInSequence(form.visitStage, await effectiveCompletedStage(client, doctorId, facts.completed_visit_stage));

  // Gate 2 (AQ-1): three same-day, same-stage forms that all clone each other are quarantined together. A mock-GPS or
  // out-of-sequence visit is quarantined below anyway and, like any log quarantined for another reason, never joins
  // a group.
  const currentAnswers: CloneAnswerSet = Object.fromEntries(
    form.answers.map((a) => [a.questionCode, { optionCode: a.optionCode, otherText: a.otherText ?? "" }]),
  );
  const clonedLogIds =
    profiling && !visit.gpsMocked && !outOfSequence
      ? await findClonedLogs(client, { mrId: ctx.userId, visitStage: form.visitStage, submittedAt: form.formSubmittedAt, answers: currentAnswers })
      : [];
  if (clonedLogIds.length > 0) {
    await quarantineClonedLogs(client, clonedLogIds);
    reasons.push(QUALITY_REASONS.CLONED_ANSWERS);
  }

  // Mock GPS: the device reported a mock-location fix for this visit. Quarantined (Q = 0, stage frozen), never refused.
  if (visit.gpsMocked) reasons.push(QUALITY_REASONS.MOCK_GPS);
  if (outOfSequence) reasons.push(QUALITY_REASONS.STAGE_OUT_OF_SEQUENCE);
  const quarantined = clonedLogIds.length > 0 || visit.gpsMocked || outOfSequence;

  // Gate 3 (CX), against this MR's own recent answers only. Every code found is stored on the current answers it
  // touches. Only a CROSS_VISIT_CONFLICT costs Q x 0.5 (and, through conflict_codes, the R contradiction count); a
  // SOFT_NUDGE code is a zero-penalty coaching note for the manager's EOD report.
  const history = await loadDoctorHistory(client, doctorId, visit.occurredAt);
  const observed = Object.fromEntries(form.answers.filter((a) => a.optionCode !== NOT_OBSERVED_OPTION_CODE).map((a) => [a.questionCode, a.optionCode]));
  const contradictions = detectDoctorContradictions({
    currentAnswers: observed,
    historicalAnswers: ownRecentAnswers(history.answers, { mrId: ctx.userId, occurredAtMs: Date.parse(visit.occurredAt) }),
    coreBlock: { timeSpent: form.timeSpent, evidenceLadder: form.evidenceLadder, hasPobOrSamplesHistory: history.hasPobOrSamples },
    hasDoctorWhatsappNumber: hasWhatsapp,
  });
  const conflictsByQuestion = new Map<string, string[]>();
  const halvedQuestions = new Set<string>();
  for (const found of contradictions) {
    for (const code of found.questionCodes.filter((c) => observed[c] !== undefined)) {
      conflictsByQuestion.set(code, [...(conflictsByQuestion.get(code) ?? []), found.code]);
      if (found.severity === "CROSS_VISIT_CONFLICT") halvedQuestions.add(code);
    }
  }

  const visit9Disputed = form.visit9Confirmation?.agreesWithProposedProfile === false;
  if (visit9Disputed) reasons.push(QUALITY_REASONS.VISIT_9_DISPUTE);

  // A joint visit that reaches the server after the Joint Visit window can no longer be decided by the ASM: it is
  // born EXPIRED_SOLO (a neutral solo visit). So is a future-dated one, whose window (keyed on form_submitted_at) a
  // forward-set phone clock would otherwise hold open. The 0020 INSERT trigger accepts only PENDING_ASM / EXPIRED_SOLO.
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.doctor_visit_logs
       (client_event_id, route_plan_id, route_target_id, doctor_id, mr_id, visit_stage, outcome, is_joint_visit,
        time_spent, evidence_ladder, products_detailed_ids, samples_given, dispensing_pob_amount_inr, next_step_agreed,
        visit9_agrees_profile, visit9_dispute_reason, private_note, form_opened_at, form_submitted_at, form_duration_sec,
        quality_multiplier_q, is_quarantined, quarantine_reasons, asm_verified_status)
     VALUES ($1, $2, $3, $4, $5, $6, 'MET', $7::boolean, $8, $9, $10::jsonb, $11::jsonb, $12, $13, $14, $15, $16,
             $17::timestamptz, $18::timestamptz, $19, $20, $21, $22::jsonb,
             CASE WHEN NOT $7::boolean THEN 'NOT_APPLICABLE'
                  WHEN $24::boolean THEN 'EXPIRED_SOLO'
                  WHEN now() - coalesce($18::timestamptz, now()) > make_interval(mins => $23::int) THEN 'EXPIRED_SOLO'
                  ELSE 'PENDING_ASM' END)
     ON CONFLICT (client_event_id) DO NOTHING
     RETURNING id`,
    [
      visit.clientUuid, visit.target.route_plan_id, visit.target.id, doctorId, ctx.userId, form.visitStage,
      await isJointVisitDay(client, visit.target.route_plan_id), form.timeSpent, form.evidenceLadder,
      JSON.stringify(form.productsDetailedIds), JSON.stringify(form.samplesGiven),
      form.dispensingPobAmountInr === undefined ? null : Math.round(form.dispensingPobAmountInr), form.nextStepAgreed,
      form.visit9Confirmation?.agreesWithProposedProfile ?? null, form.visit9Confirmation?.disputeReason ?? null,
      form.privateNote ?? null, form.formOpenedAt, form.formSubmittedAt, durationSec, quarantined ? 0 : roundQ(logQ),
      quarantined, JSON.stringify(reasons), ctx.jointVisitWindowMinutes, clock.futureDated,
    ],
  );
  const logId = rows[0]?.id;
  if (logId === undefined) return; // replay: already recorded

  if (form.answers.length > 0) {
    const answerQ = (code: string) =>
      quarantined ? 0 : roundQ(logQ * (halvedQuestions.has(code) ? CONTRADICTION_Q_FACTOR : 1));
    await client.query(
      `INSERT INTO public.doctor_visit_answers
         (visit_log_id, doctor_id, mr_id, visit_stage, question_code, option_code, other_text, source_tag, source_weight_s,
          quality_multiplier_q, is_quarantined, conflict_codes)
       SELECT $1::uuid, $2::uuid, $3::uuid, $4::integer, u.question_code, u.option_code, u.other_text, u.source_tag,
              u.source_weight_s, u.quality_multiplier_q, $5::boolean, u.conflict_codes::jsonb
       FROM unnest($6::text[], $7::text[], $8::text[], $9::text[], $10::numeric[], $11::numeric[], $12::text[])
         AS u(question_code, option_code, other_text, source_tag, source_weight_s, quality_multiplier_q, conflict_codes)`,
      [
        logId, doctorId, ctx.userId, form.visitStage, quarantined,
        form.answers.map((a) => a.questionCode),
        form.answers.map((a) => a.optionCode),
        form.answers.map((a) => a.otherText ?? null),
        form.answers.map((a) => a.sourceTag),
        form.answers.map((a) => QUESTION_SOURCE_WEIGHTS[a.sourceTag]),
        form.answers.map((a) => answerQ(a.questionCode)),
        form.answers.map((a) => JSON.stringify(conflictsByQuestion.get(a.questionCode) ?? [])),
      ],
    );
  }
  if (facts.is_dispensing) await insertShelfStocks(client, { doctorVisitLogId: logId }, clinicStock);
}

/**
 * Upgraded Did Not Meet: logged against the stage the doctor is due for, never advancing it (the trigger only
 * advances MET logs). A refusal is the bottom of the evidence ladder.
 */
export async function recordDoctorDidNotMeet(ctx: ExecutionCtx, visit: ExecutionVisit, details: DidNotMeetDetails): Promise<void> {
  const { client } = ctx;
  const doctorId = targetDoctorId(visit);
  const facts = await loadDoctorFacts(client, doctorId);
  await client.query(
    `INSERT INTO public.doctor_visit_logs
       (client_event_id, route_plan_id, route_target_id, doctor_id, mr_id, visit_stage, outcome,
        did_not_meet_reason_code, did_not_meet_note, is_joint_visit, evidence_ladder)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (client_event_id) DO NOTHING`,
    [
      visit.clientUuid, visit.target.route_plan_id, visit.target.id, doctorId, ctx.userId,
      Math.min(POST_HANDOVER_VISIT_STAGE, facts.completed_visit_stage + 1), details.category, details.reasonCode,
      details.note ?? null, await isJointVisitDay(client, visit.target.route_plan_id),
      details.category === "REFUSED_TO_MEET" ? 0 : null,
    ],
  );
}
