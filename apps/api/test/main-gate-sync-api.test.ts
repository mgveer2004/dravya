import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { getQuestionsForStage, NOT_OBSERVED_OPTION_CODE, QUESTION_BANK_VERSION, routeWeekStart, type Question } from "@dravya/shared";
import { createFieldHarness, iso, MG_PIN, sniperFix, visitItem, watermarkFix, type Harness, type Json } from "./support/field-harness.ts";

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const plainOptions = (q: Question) =>
  q.options.filter((o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp);

/** Stage-1 answers; `picks[i]` is the option index of question i, so every doctor can get a genuinely different form. */
const stageOneAnswers = (picks: readonly number[]): Json[] =>
  getQuestionsForStage(1).map((q, i) => {
    const options = plainOptions(q);
    return { questionCode: q.code, optionCode: options[picks[i]! % options.length]!.code, sourceTag: "SAW_MYSELF" };
  });

/**
 * Gate 2: one 60 s dwell at a shared MAIN_GATE pin unlocks every doctor of the facility on the phone, which then
 * submits one VISIT_SUBMISSION per doctor carrying the SAME arrival / dwell / watermark evidence and near-identical
 * Sniper fixes, often in one offline batch. The server must record a distinct visit + questionnaire_instance per
 * doctor and must never reject, quarantine or flag the 2nd / 3rd doctor for re-using the gate's dwell.
 * MR3's Joint Visit Day carries Mg1 / Mg2 / Mg3 on one stop at MG_PIN (Mg1 owns the pin).
 */
describe("MAIN_GATE shared dwell: per-doctor visits through POST /api/sync/batch (HTTP + PGlite)", () => {
  let h: Harness;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const num = async (text: string, params: unknown[] = []) => Number((await owner<{ n: string | number }>(text, params))[0]!.n);
  const accepted = (r: Json) => assert.equal(r.status, "ACCEPTED", JSON.stringify(r));

  /** The single gate dwell every doctor's submission shares. */
  const arrivedAt = iso(-400);
  const dwellCompletedAt = iso(-340);
  const gateWatermark = watermarkFix(MG_PIN, 9);

  const gateVisit = (targetId: string, picks: readonly number[], metersNorth: number): Json =>
    visitItem(
      targetId,
      {
        arrived_at: arrivedAt,
        dwell_completed_at: dwellCompletedAt,
        time_on_site_seconds: 300,
        sniper_fix: sniperFix(MG_PIN, metersNorth, 9),
        watermark_fix: gateWatermark,
        doctorVisitExecution: {
          questionBankVersion: QUESTION_BANK_VERSION,
          visitStage: 1,
          timeSpent: "THREE_TO_FIVE_MIN",
          evidenceLadder: 2,
          productsDetailedIds: [h.ids.P1],
          samplesGiven: [],
          nextStepAgreed: "FOLLOW_UP_VISIT",
          answers: stageOneAnswers(picks),
          formOpenedAt: iso(-250),
          formSubmittedAt: iso(-120),
        },
      },
      { occurred_at: iso(-120) },
    );

  const visitsOf = (clientUuids: readonly string[]) =>
    owner<{ id: string; doctor_id: string; status: string; route_stop_target_id: string; dwell_completed_at: Date }>(
      "SELECT id, doctor_id, status::text AS status, route_stop_target_id, dwell_completed_at FROM public.visits WHERE client_uuid = ANY($1::uuid[])",
      [clientUuids],
    );
  const formsOf = (doctorIds: readonly string[]) =>
    owner<{ id: string; doctor_id: string; status: string; visit_id: string | null }>(
      "SELECT id, doctor_id, status::text AS status, visit_id FROM public.questionnaire_instances WHERE doctor_id = ANY($1::uuid[])",
      [doctorIds],
    );
  const logsOf = (clientUuids: readonly string[]) =>
    owner<{ doctor_id: string; is_quarantined: boolean; quality_multiplier_q: string; quarantine_reasons: string[] }>(
      "SELECT doctor_id, is_quarantined, quality_multiplier_q, quarantine_reasons FROM public.doctor_visit_logs WHERE client_event_id = ANY($1::text[])",
      [clientUuids],
    );
  const alertsOfMr3 = () => num("SELECT count(*) AS n FROM public.field_alerts WHERE subject_user_id = $1", [h.uid("MR3")]);
  const visitCount = (doctorId: string) => num("SELECT total_visit_count AS n FROM public.doctors WHERE id = $1", [doctorId]);

  before(async () => {
    h = await createFieldHarness();
    h.ok(await h.call("MR3", "POST", `/api/routes/${h.route.MR3_TODAY}/start`, {}));
  });
  after(async () => {
    await h.close();
  });

  it("one offline batch with all three gate doctors (one shared dwell) is accepted as three distinct visits and forms", async () => {
    const gate = ["Mg1", "Mg2", "Mg3"] as const;
    const doctorIds = gate.map((key) => h.ent[key]!);
    const targets = await Promise.all(gate.map((key) => h.targetOf("MR3_TODAY", key)));
    const pendingForms = await formsOf(doctorIds);
    assert.equal(pendingForms.length, 3, "Start Navigation froze one form per doctor, not one per gate");
    assert.ok(pendingForms.every((f) => f.status === "PENDING" && f.visit_id === null));

    const alertsBefore = await alertsOfMr3();
    const items = [gateVisit(targets[0]!, [0, 0, 0, 0, 0], 3), gateVisit(targets[1]!, [1, 1, 1, 1, 1], 4), gateVisit(targets[2]!, [2, 2, 2, 2, 2], 3)];
    for (const result of await h.sync("MR3", items)) accepted(result);

    const visits = await visitsOf(items.map((i) => i.client_uuid as string));
    assert.equal(visits.length, 3);
    assert.equal(new Set(visits.map((v) => v.id)).size, 3);
    assert.deepEqual(new Set(visits.map((v) => v.doctor_id)), new Set(doctorIds));
    assert.deepEqual(new Set(visits.map((v) => v.route_stop_target_id)), new Set(targets));
    for (const v of visits) {
      assert.equal(v.status, "ON_SITE");
      assert.equal(v.dwell_completed_at.toISOString(), dwellCompletedAt, "every doctor keeps the one shared gate dwell");
    }

    const forms = await formsOf(doctorIds);
    assert.equal(forms.length, 3);
    for (const form of forms) {
      assert.equal(form.status, "SUBMITTED");
      assert.equal(form.visit_id, visits.find((v) => v.doctor_id === form.doctor_id)!.id, "each form binds to its own doctor's visit");
    }

    const logs = await logsOf(items.map((i) => i.client_uuid as string));
    assert.equal(logs.length, 3);
    for (const log of logs) {
      assert.equal(log.is_quarantined, false, log.doctor_id);
      assert.equal(Number(log.quality_multiplier_q), 1, log.doctor_id);
      assert.deepEqual(log.quarantine_reasons, [], log.doctor_id);
    }
    assert.equal(await alertsOfMr3(), alertsBefore, "no alert is raised for re-using the gate dwell");
    for (const id of doctorIds) assert.equal(await visitCount(id), 1);

    // The flusher retrying the same batch is idempotent: nothing is counted twice.
    for (const result of await h.sync("MR3", items)) accepted(result);
    assert.equal((await visitsOf(items.map((i) => i.client_uuid as string))).length, 3);
    for (const id of doctorIds) assert.equal(await visitCount(id), 1);
  });

  it("an ad-hoc doctor added at the same gate submits on the carried dwell (no second dwell) without a flag", async () => {
    const created = h.ok(
      await h.call("MR3", "POST", "/api/doctors", {
        micro_area_id: h.ids.MYS_A1_M1,
        latitude: MG_PIN.lat,
        longitude: MG_PIN.lon,
        pin_accuracy_meters: 8,
        full_name: "Dr. Field Mg4",
        clinic_name: "Mg4 Clinic",
        facility_type: "MAIN_GATE",
      }),
      201,
    ).doctor as Json;
    const mg4 = created.id as string;
    h.ok(await h.call("ASM2", "POST", `/api/approvals/doctor/${mg4}/approve`, {}));
    await owner("UPDATE public.doctors SET shared_pin_doctor_id = $1 WHERE id = $2", [h.ent.Mg1, mg4]);

    const targetId = randomUUID();
    const adHoc: Json = {
      client_uuid: randomUUID(),
      event_type: "AD_HOC_STOP_ADDED",
      occurred_at: iso(-200),
      payload: {
        route_plan_id: h.route.MR3_TODAY,
        route_plan_stop_id: randomUUID(),
        targets: [{ route_stop_target_id: targetId, target_type: "DOCTOR", doctor_id: mg4 }],
      },
    };
    // Differs from each earlier gate form in at least two answers, so the AQ-1 clone gate stays quiet.
    const visit = gateVisit(targetId, [0, 1, 2, 1, 3], 2);
    const [stopResult, visitResult] = await h.sync("MR3", [adHoc, visit]);
    accepted(stopResult!);
    accepted(visitResult!);

    const [form] = await formsOf([mg4]);
    const [row] = await visitsOf([visit.client_uuid as string]);
    assert.ok(form && row);
    assert.equal(row.status, "ON_SITE");
    assert.equal(row.dwell_completed_at.toISOString(), dwellCompletedAt);
    assert.equal(form.status, "SUBMITTED");
    assert.equal(form.visit_id, row.id);
    const [log] = await logsOf([visit.client_uuid as string]);
    assert.ok(log);
    assert.equal(log.is_quarantined, false);
    assert.deepEqual(log.quarantine_reasons, []);

    // Ad-hoc is the only reason it does not count yet: an UNAPPROVED_DEVIATION waits for the ASM, not for a dwell.
    const [deviation] = await owner<{ deviation_status: string; counts_toward_kpi: boolean }>(
      "SELECT deviation_status::text AS deviation_status, counts_toward_kpi FROM public.visits WHERE id = $1",
      [row.id],
    );
    assert.deepEqual(deviation, { deviation_status: "UNAPPROVED_DEVIATION", counts_toward_kpi: false });
    assert.equal(await visitCount(mg4), 0);
    // The 21:30 IST ad-hoc review window belongs to the route date: late in the evening, move the route to tomorrow.
    const [clock] = await owner<{ m: number }>(
      "SELECT (extract(hour FROM now() AT TIME ZONE 'Asia/Kolkata') * 60 + extract(minute FROM now() AT TIME ZONE 'Asia/Kolkata'))::int AS m",
    );
    if (clock!.m >= 21 * 60 + 15) {
      const tomorrow = addDays(h.today, 1);
      await owner("UPDATE public.route_plans SET plan_date = $2::date, week_start_date = $3::date WHERE id = $1", [
        h.route.MR3_TODAY, tomorrow, routeWeekStart(tomorrow),
      ]);
    }
    h.ok(await h.call("ASM2", "POST", `/api/visits/${row.id}/ad-hoc-decision`, { decision: "APPROVED" }));
    assert.equal(await visitCount(mg4), 1);
  });
});
