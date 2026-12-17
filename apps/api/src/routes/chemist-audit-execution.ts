import type { ChemistAuditExecution, DidNotMeetDetails, LaunchSurveyResponse } from "@dravya/shared";
import type { DbClient } from "../db/types.ts";
import {
  checkFormClock,
  CHEMIST_SPEED_TAP_SECONDS,
  CLOCK_TAMPER_Q,
  formDurationSec,
  QUALITY_REASONS,
  SPEED_TAP_Q,
} from "./execution-gates.ts";
import { assertRouteDayProducts, insertShelfStocks, type ExecutionCtx, type ExecutionVisit } from "./execution-store.ts";
import { FieldReject } from "./field-common.ts";

/** Shelf states that mean "no Dravya on this shelf" for the CV-2 cross-check. */
const EMPTY_SHELF_STATUSES: ReadonlySet<string> = new Set(["NEVER_STOCKED", "OUT_OF_STOCK"]);
const CV_2_LOOKBACK = "30 days";

const targetChemistId = (visit: ExecutionVisit): string => {
  if (visit.target.target_type !== "CHEMIST" || visit.target.chemist_id === null) throw new FieldReject("VALIDATION_FAILED");
  return visit.target.chemist_id;
};

async function linkedDoctorIds(client: DbClient, chemistId: string): Promise<Set<string>> {
  const { rows } = await client.query<{ doctor_id: string }>(
    `SELECT lnk.doctor_id
     FROM public.doctor_chemist_links AS lnk
     JOIN public.doctors AS d ON d.id = lnk.doctor_id
     WHERE lnk.chemist_id = $1 AND lnk.status <> 'REJECTED' AND d.status::text <> 'REJECTED'`,
    [chemistId],
  );
  return new Set(rows.map((r) => r.doctor_id));
}

/**
 * The Launch Survey is answered once per survey and chemist: an answer for a survey that is inactive, outside its
 * window or outside the chemist's Area, or one already on record, is skipped without failing the audit.
 */
async function recordSurveyResponse(
  client: DbClient,
  input: { auditId: string; chemistId: string; occurredAt: string; response: LaunchSurveyResponse },
): Promise<void> {
  const { response } = input;
  await client.query(
    `INSERT INTO public.chemist_survey_responses
       (survey_id, chemist_audit_id, chemist_id, category_movement, leading_brand, sales_driver, stocking_interest)
     SELECT s.id, $2::uuid, $3::uuid, $5, $6, $7, $8
     FROM public.launch_surveys AS s
     WHERE s.id = $1 AND s.is_active AND s.starts_at <= $4::timestamptz AND s.ends_at > $4::timestamptz
       AND EXISTS (
         SELECT 1 FROM public.chemists AS c
         JOIN public.micro_areas AS m ON m.id = c.micro_area_id
         WHERE c.id = $3 AND s.area_ids ? m.area_id::text
       )
     ON CONFLICT ON CONSTRAINT chemist_survey_responses_survey_chemist_key DO NOTHING`,
    [
      response.surveyId, input.auditId, input.chemistId, input.occurredAt, response.categoryMovement,
      response.leadingBrand, response.salesDriver, response.stockingInterest,
    ],
  );
}

/**
 * Gate 4 (CV-2): the chemist has not seen the doctor's Dravya prescriptions and no Dravya is on the shelf, so the
 * auditing MR's own "writes Dravya regularly" claims for that doctor from the CV_2_LOOKBACK before the audit (by real
 * visit time: the visit's occurred_at, else the form submit time) are quarantined. A claim made after the audit, one
 * already quarantined, or another MR's claim is left alone.
 */
async function crossCheckDoctorClaims(
  client: DbClient,
  input: { doctorIds: readonly string[]; auditorMrId: string; occurredAt: string },
): Promise<void> {
  if (input.doctorIds.length === 0) return;
  await client.query(
    `UPDATE public.doctor_visit_answers AS x
     SET is_quarantined = true,
         quality_multiplier_q = 0,
         conflict_codes = x.conflict_codes || jsonb_build_array($2::text)
     FROM public.doctor_visit_logs AS l
     LEFT JOIN public.visits AS v ON v.route_stop_target_id = l.route_target_id
     WHERE l.id = x.visit_log_id
       AND x.doctor_id = ANY($1::uuid[]) AND x.question_code = 'V3_Q5' AND x.option_code = 'YES_REGULARLY'
       AND NOT x.is_quarantined AND x.mr_id = $5::uuid
       AND coalesce(v.occurred_at, l.form_submitted_at, x.created_at) >= $3::timestamptz - $4::interval
       AND coalesce(v.occurred_at, l.form_submitted_at, x.created_at) <= $3::timestamptz`,
    [input.doctorIds, QUALITY_REASONS.CHEMIST_CONTRADICTION, input.occurredAt, CV_2_LOOKBACK, input.auditorMrId],
  );
}

export async function recordChemistAudit(ctx: ExecutionCtx, visit: ExecutionVisit, form: ChemistAuditExecution): Promise<void> {
  const { client } = ctx;
  const chemistId = targetChemistId(visit);

  const linked = await linkedDoctorIds(client, chemistId);
  const rcpaDoctorIds = form.linkedDoctorRcpa.map((r) => r.doctorId);
  const attributed = form.pobAttributedDoctorIds ?? [];
  // An empty prescription check is only for an independent chemist; every doctor named must be linked to this shop.
  if (rcpaDoctorIds.length === 0 && linked.size > 0) throw new FieldReject("VALIDATION_FAILED");
  if ([...rcpaDoctorIds, ...attributed].some((id) => !linked.has(id))) throw new FieldReject("VALIDATION_FAILED");
  await assertRouteDayProducts(client, form.shelfStocks.map((s) => s.productId), visit.target.plan_date);

  const durationSec = formDurationSec(form);
  const clock = checkFormClock(form, Date.now());
  // Same clock guard as the doctor form: a negative duration is stored as 0 and replaces AQ-3 (its real length is unknown).
  const speedTap = !clock.negativeDuration && durationSec < CHEMIST_SPEED_TAP_SECONDS;
  const reasons = [
    ...(clock.futureDated ? [QUALITY_REASONS.CLOCK_SKEW_FUTURE] : []),
    ...(clock.negativeDuration ? [QUALITY_REASONS.CLOCK_NEGATIVE_DURATION] : []),
    ...(speedTap ? [QUALITY_REASONS.SPEED_ENTRY] : []),
    ...(visit.gpsMocked ? [QUALITY_REASONS.MOCK_GPS] : []),
  ];
  let auditQ = 1;
  if (clock.futureDated || clock.negativeDuration) auditQ = Math.min(auditQ, CLOCK_TAMPER_Q);
  if (speedTap) auditQ = Math.min(auditQ, SPEED_TAP_Q);
  // A mock-location audit is quarantined silently: it earns no RCPA / POB evidence for anyone.
  if (visit.gpsMocked) auditQ = 0;

  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.chemist_visit_audits
       (client_event_id, route_plan_id, route_target_id, chemist_id, mr_id, outcome, top_competitor_brand,
        competitor_issue, dravya_counter_issue, pob_amount_inr, pob_attributed_doctor_ids, private_note,
        form_opened_at, form_submitted_at, form_duration_sec, quality_multiplier_q, quarantine_reasons, is_quarantined)
     VALUES ($1, $2, $3, $4, $5, 'MET', $6, $7, $8, $9, $10::jsonb, $11, $12::timestamptz, $13::timestamptz, $14, $15, $16::jsonb, $17)
     ON CONFLICT (client_event_id) DO NOTHING
     RETURNING id`,
    [
      visit.clientUuid, visit.target.route_plan_id, visit.target.id, chemistId, ctx.userId, form.topCompetitorBrand,
      form.competitorIssue, form.dravyaCounterIssue, form.pobAmountInr === undefined ? null : Math.round(form.pobAmountInr),
      JSON.stringify(attributed), form.privateNote ?? null, form.formOpenedAt, form.formSubmittedAt, durationSec,
      auditQ, JSON.stringify(reasons), visit.gpsMocked,
    ],
  );
  const auditId = rows[0]?.id;
  if (auditId === undefined) return; // replay: already recorded

  if (form.linkedDoctorRcpa.length > 0) {
    await client.query(
      `INSERT INTO public.chemist_doctor_rcpa (chemist_audit_id, doctor_id, writes_dravya)
       SELECT $1::uuid, u.doctor_id, u.writes_dravya FROM unnest($2::uuid[], $3::text[]) AS u(doctor_id, writes_dravya)`,
      [auditId, rcpaDoctorIds, form.linkedDoctorRcpa.map((r) => r.writesDravya)],
    );
  }
  await insertShelfStocks(client, { chemistAuditId: auditId }, form.shelfStocks);
  if (form.launchSurveyResponse) {
    await recordSurveyResponse(client, { auditId, chemistId, occurredAt: visit.occurredAt, response: form.launchSurveyResponse });
  }

  // Only a trusted audit (Q = 1, the same bar as the corroboration bonus) may quarantine a doctor claim: a speed-tapped
  // or clock-tampered audit is itself suspect.
  if (!visit.gpsMocked && auditQ >= 1 && form.shelfStocks.every((s) => EMPTY_SHELF_STATUSES.has(s.status))) {
    const notSeen = form.linkedDoctorRcpa.filter((r) => r.writesDravya === "NOT_SEEN").map((r) => r.doctorId);
    await crossCheckDoctorClaims(client, { doctorIds: notSeen, auditorMrId: ctx.userId, occurredAt: visit.occurredAt });
  }
}

export async function recordChemistDidNotMeet(ctx: ExecutionCtx, visit: ExecutionVisit, details: DidNotMeetDetails): Promise<void> {
  await ctx.client.query(
    `INSERT INTO public.chemist_visit_audits
       (client_event_id, route_plan_id, route_target_id, chemist_id, mr_id, outcome, did_not_meet_reason_code, did_not_meet_note)
     VALUES ($1, $2, $3, $4, $5, 'DID_NOT_MEET', $6, $7)
     ON CONFLICT (client_event_id) DO NOTHING`,
    [visit.clientUuid, visit.target.route_plan_id, visit.target.id, targetChemistId(visit), ctx.userId, details.reasonCode, details.note ?? null],
  );
}
