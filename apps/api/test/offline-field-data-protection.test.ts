import "./support/quiet.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  ChemistAuditExecutionSchema,
  getQuestionsForStage,
  NOT_OBSERVED_OPTION_CODE,
  QUESTION_BANK_VERSION,
  routeWeekStart,
  toCompetitorPresetOptionCode,
  type Question,
} from "@dravya/shared";
import { CLOCK_TAMPER_Q, QUALITY_REASONS } from "../src/routes/execution-gates.ts";
import { isLateAutoClosedVisit } from "../src/routes/field-closing.ts";
import { closeStaleOpenRoutes } from "../src/services/route-auto-close.ts";
import { createFieldHarness, iso, visitItem, type Harness, type Json } from "./support/field-harness.ts";

const plainOptions = (q: Question) =>
  q.options.filter((o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp);

const stageAnswers = (stage: number, variant = 0, over: Record<string, Json> = {}): Json[] =>
  getQuestionsForStage(stage).map((q) => {
    const options = plainOptions(q);
    return over[q.code] ?? { questionCode: q.code, optionCode: options[variant % options.length]!.code, sourceTag: "SAW_MYSELF" };
  });

const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** An instant on an IST calendar day, as the UTC ISO string a phone sends. */
const istAt = (date: string, hhmmss: string) => new Date(`${date}T${hhmmss}+05:30`).toISOString();

/**
 * Pass A (protect real field data), over real Express HTTP against PGlite with forced RLS. No new migration:
 *  1. an offline visit from before the 23:30 IST auto-close still closes its EOD_AUTO_DIVERT target when it syncs late;
 *  2. a chemist audit with a backwards / future phone clock is accepted and soft-capped like a doctor form;
 *  3. a product retired after the route day began never drops a queued visit; unknown products are still refused.
 */
describe("Pass A: offline field data protection (HTTP + PGlite)", () => {
  let h: Harness;
  let yesterday: string;
  let lateRoute: string;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const accepted = (r: Json) => assert.equal(r.status, "ACCEPTED", JSON.stringify(r));
  const rejected = (r: Json, code: string) => {
    assert.equal(r.status, "REJECTED", JSON.stringify(r));
    assert.equal(r.error_code, code, JSON.stringify(r));
  };

  const doctorForm = (stage: number, answers: Json[], over: Json = {}): Json => ({
    questionBankVersion: QUESTION_BANK_VERSION,
    visitStage: stage,
    timeSpent: "THREE_TO_FIVE_MIN",
    evidenceLadder: 2,
    productsDetailedIds: [h.ids.P1],
    samplesGiven: [],
    nextStepAgreed: "FOLLOW_UP_VISIT",
    answers,
    formOpenedAt: iso(-400),
    formSubmittedAt: iso(-100),
    ...over,
  });
  const chemistForm = (over: Json = {}): Json => ({
    linkedDoctorRcpa: [],
    topCompetitorBrand: "Calpol",
    competitorIssue: "NONE",
    shelfStocks: [{ productId: h.ids.P1, status: "IN_STOCK", shelfUnits: 10 }],
    dravyaCounterIssue: "NONE",
    formOpenedAt: iso(-400),
    formSubmittedAt: iso(-100),
    ...over,
  });

  const lateTarget = async (key: string) =>
    (await owner<{ id: string }>(
      `SELECT t.id FROM public.route_stop_targets AS t JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
       WHERE s.route_plan_id = $1 AND (t.doctor_id = $2 OR t.chemist_id = $2)`,
      [lateRoute, h.ent[key]],
    ))[0]!.id;
  const targetRow = async (targetId: string) =>
    (await owner<{ status: string; stop_status: string; completed_at: Date | null; finished_at: Date | null }>(
      `SELECT t.status::text AS status, s.status::text AS stop_status, s.completed_at, t.finished_at
       FROM public.route_stop_targets AS t JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id WHERE t.id = $1`,
      [targetId],
    ))[0]!;
  const visitCount = async (key: string) =>
    (await owner<{ n: number }>("SELECT total_visit_count AS n FROM public.doctors WHERE id = $1", [h.ent[key]]))[0]!.n;
  const reliabilityOf = async (who: string) =>
    (await owner<Json>("SELECT breakdown_json FROM public.mr_reliability_scores WHERE mr_id = $1", [h.uid(who)]))[0];

  before(async () => {
    h = await createFieldHarness();
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
    await owner("UPDATE public.doctors SET is_dispensing = true WHERE id = $1", [h.ent.Qz5]);

    // Yesterday's started route that the MR never ended: the 23:30 IST auto-close is what closes it.
    yesterday = shiftDate(h.today, -1);
    const [plan] = await owner<{ id: string }>(
      `INSERT INTO public.route_plans
         (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, is_joint_visit_day, route_started_at)
       VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(), false, $5::timestamptz)
       RETURNING id`,
      [h.uid("MR1"), h.uid("ASM1"), yesterday, routeWeekStart(yesterday), istAt(yesterday, "09:00:00")],
    );
    lateRoute = plan!.id;
    const stops: Array<Array<{ doctor?: string; chemist?: string; linked?: boolean }>> = [
      [{ doctor: "Gon20" }], [{ chemist: "Chon" }], [{ doctor: "Gon50" }], [{ doctor: "Gfar" }], [{ doctor: "Gwm45" }],
      [{ doctor: "Dlinked" }, { chemist: "Clnk", linked: true }],
    ];
    for (const [index, targets] of stops.entries()) {
      const [stop] = await owner<{ id: string }>(
        "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by) VALUES ($1, $2, 'ASM_PLANNED', $3) RETURNING id",
        [lateRoute, index + 1, h.uid("ASM1")],
      );
      for (const t of targets) {
        await owner(
          "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, chemist_id, is_linked_chemist) VALUES ($1, $2::public.target_type, $3, $4, $5)",
          [stop!.id, t.doctor ? "DOCTOR" : "CHEMIST", t.doctor ? h.ent[t.doctor] : null, t.chemist ? h.ent[t.chemist] : null, t.linked ?? false],
        );
      }
    }
  });
  after(async () => {
    await h.close();
  });

  describe("Fix 1: late sync after the 23:30 IST auto-close", () => {
    it("isLateAutoClosedVisit: inside [IST midnight, 23:30 IST] of the route day, no visit row, visit outcomes only", () => {
      const target = { status: "EOD_AUTO_DIVERT", plan_date: "2026-12-15", has_visit: false };
      assert.equal(isLateAutoClosedVisit(target, "ON_SITE", "2026-12-15T11:30:00.000Z"), true, "17:00 IST");
      assert.equal(isLateAutoClosedVisit(target, "DID_NOT_MEET", "2026-12-15T18:00:00.000Z"), true, "23:30:00 IST is on the cutoff");
      assert.equal(isLateAutoClosedVisit(target, "SUBMITTED_VIA_WATERMARK", "2026-12-14T18:30:00.000Z"), true, "00:00 IST");
      assert.equal(isLateAutoClosedVisit(target, "ON_SITE", "2026-12-15T18:00:01.000Z"), false, "after 23:30 IST");
      assert.equal(isLateAutoClosedVisit(target, "ON_SITE", "2026-12-14T18:29:59.000Z"), false, "before the route day");
      assert.equal(isLateAutoClosedVisit({ ...target, has_visit: true }, "ON_SITE", "2026-12-15T11:30:00.000Z"), false);
      assert.equal(isLateAutoClosedVisit({ ...target, status: "ON_SITE" }, "ON_SITE", "2026-12-15T11:30:00.000Z"), false);
      for (const status of ["LEFT_WITHOUT_SUBMIT", "MR_DIVERTED", "EOD_AUTO_DIVERT"]) {
        assert.equal(isLateAutoClosedVisit(target, status, "2026-12-15T11:30:00.000Z"), false, status);
      }
    });

    it("a visit synced before the sweep closes its target; the sweep diverts only PLANNED targets and rolls each stop up", async () => {
      accepted((await h.sync("MR1", [visitItem(await lateTarget("Gwm45"), {}, { occurred_at: istAt(yesterday, "10:00:00") })]))[0]!);
      const dlinked = visitItem(await lateTarget("Dlinked"), { arrived_at: istAt(yesterday, "10:55:00") }, { occurred_at: istAt(yesterday, "11:00:00") });
      accepted((await h.sync("MR1", [dlinked]))[0]!);
      assert.equal((await targetRow(await lateTarget("Dlinked"))).stop_status, "ARRIVED", "the linked chemist is still open");

      // A fixed clock just after IST midnight: yesterday's route is due, today's never is, whenever the suite runs.
      const closed = await h.sessions.withAdminSession((db) => closeStaleOpenRoutes(db, new Date(`${h.today}T00:00:01+05:30`)));
      assert.equal(closed, 1);
      for (const key of ["Gon20", "Chon", "Gon50", "Gfar"]) {
        const row = await targetRow(await lateTarget(key));
        assert.deepEqual([row.status, row.stop_status], ["EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT"], key);
      }
      assert.equal((await targetRow(await lateTarget("Gwm45"))).status, "ON_SITE");
      // 0026: the worked doctor of an unfinished stop keeps ON_SITE; only its PLANNED chemist sibling is diverted,
      // and the stop rolls up to COMPLETED like refreshStops.
      const dlinkedRow = await targetRow(await lateTarget("Dlinked"));
      assert.deepEqual([dlinkedRow.status, dlinkedRow.stop_status], ["ON_SITE", "COMPLETED"]);
      const clnkRow = await targetRow(await lateTarget("Clnk"));
      assert.deepEqual([clnkRow.status, clnkRow.stop_status], ["EOD_AUTO_DIVERT", "COMPLETED"]);
      const [visits] = await owner<{ n: number }>("SELECT count(*)::int AS n FROM public.visits WHERE route_plan_id = $1", [lateRoute]);
      assert.equal(visits!.n, 2, "the auto-close writes no visit rows");
    });

    it("accepts a 17:00 IST doctor visit synced the next morning: target, stop, KPI and replay", async () => {
      const before = await visitCount("Gon20");
      const item = visitItem(
        await lateTarget("Gon20"),
        { doctorVisitExecution: doctorForm(1, stageAnswers(1, 0), { formOpenedAt: istAt(yesterday, "16:55:00"), formSubmittedAt: istAt(yesterday, "17:00:00") }) },
        { occurred_at: istAt(yesterday, "17:00:00") },
      );
      accepted((await h.sync("MR1", [item]))[0]!);

      const row = await targetRow(await lateTarget("Gon20"));
      assert.equal(row.status, "ON_SITE");
      assert.equal(row.stop_status, "COMPLETED");
      assert.equal(row.finished_at?.toISOString(), istAt(yesterday, "17:00:00"));
      assert.equal(row.completed_at?.toISOString(), istAt(yesterday, "17:00:00"));
      const [visit] = await owner<Json>("SELECT status::text AS status, met, counts_toward_kpi FROM public.visits WHERE client_uuid = $1", [item.client_uuid]);
      assert.deepEqual(visit, { status: "ON_SITE", met: true, counts_toward_kpi: true });
      assert.equal(await visitCount("Gon20"), before + 1, "a met planned visit counts once");
      const [log] = await owner<Json>("SELECT route_plan_id, quarantine_reasons FROM public.doctor_visit_logs WHERE client_event_id = $1", [item.client_uuid]);
      assert.equal(log!.route_plan_id, lateRoute);
      assert.deepEqual(log!.quarantine_reasons, []);

      accepted((await h.sync("MR1", [item]))[0]!);
      const [counts] = await owner<{ v: number; l: number }>(
        `SELECT (SELECT count(*)::int FROM public.visits WHERE route_stop_target_id = $1) AS v,
                (SELECT count(*)::int FROM public.doctor_visit_logs WHERE route_target_id = $1) AS l`,
        [await lateTarget("Gon20")],
      );
      assert.deepEqual(counts, { v: 1, l: 1 });
      assert.equal(await visitCount("Gon20"), before + 1, "a replay never counts twice");
    });

    it("accepts a late chemist audit, a late Did Not Meet, and a late audit on a stop whose sibling the sweep overwrote", async () => {
      const audit = visitItem(
        await lateTarget("Chon"),
        { chemistAuditExecution: chemistForm({ formOpenedAt: istAt(yesterday, "17:25:00"), formSubmittedAt: istAt(yesterday, "17:30:00") }) },
        { occurred_at: istAt(yesterday, "17:30:00") },
      );
      const dnm = visitItem(
        await lateTarget("Gon50"),
        { status: "DID_NOT_MEET", met: false, did_not_meet_reason: "Doctor on leave", didNotMeetDetails: { category: "NOT_AVAILABLE", reasonCode: "ON_LEAVE" } },
        { occurred_at: istAt(yesterday, "16:00:00") },
      );
      const linked = visitItem(
        await lateTarget("Clnk"),
        {
          chemistAuditExecution: chemistForm({
            linkedDoctorRcpa: [{ doctorId: h.ent.Dlinked, writesDravya: "REGULARLY" }],
            formOpenedAt: istAt(yesterday, "11:05:00"),
            formSubmittedAt: istAt(yesterday, "11:10:00"),
          }),
        },
        { occurred_at: istAt(yesterday, "11:10:00") },
      );
      for (const r of await h.sync("MR1", [audit, dnm, linked])) accepted(r);

      assert.deepEqual(
        [(await targetRow(await lateTarget("Chon"))).status, (await targetRow(await lateTarget("Chon"))).stop_status],
        ["ON_SITE", "COMPLETED"],
      );
      const [chemistRow] = await owner<Json>("SELECT outcome, form_duration_sec FROM public.chemist_visit_audits WHERE client_event_id = $1", [audit.client_uuid]);
      assert.deepEqual(chemistRow, { outcome: "MET", form_duration_sec: 300 });
      assert.deepEqual(
        [(await targetRow(await lateTarget("Gon50"))).status, (await targetRow(await lateTarget("Gon50"))).stop_status],
        ["DID_NOT_MEET", "COMPLETED"],
      );
      const [dnmLog] = await owner<Json>("SELECT outcome FROM public.doctor_visit_logs WHERE client_event_id = $1", [dnm.client_uuid]);
      assert.equal(dnmLog!.outcome, "NOT_AVAILABLE");

      const clnk = await targetRow(await lateTarget("Clnk"));
      assert.deepEqual([clnk.status, clnk.stop_status], ["ON_SITE", "COMPLETED"]);
      assert.equal(clnk.completed_at?.toISOString(), istAt(yesterday, "11:10:00"), "the sweep's stamp on the sibling is ignored");
    });

    it("still refuses a visit after 23:30 IST, before the route day, or on a target that already has a closing visit", async () => {
      const gfar = await lateTarget("Gfar");
      rejected((await h.sync("MR1", [visitItem(gfar, {}, { occurred_at: istAt(yesterday, "23:45:00") })]))[0]!, "TARGET_ALREADY_CLOSED");
      rejected((await h.sync("MR1", [visitItem(gfar, {}, { occurred_at: istAt(shiftDate(yesterday, -1), "23:00:00") })]))[0]!, "TARGET_ALREADY_CLOSED");
      assert.equal((await targetRow(gfar)).status, "EOD_AUTO_DIVERT");

      // Worked before the sweep (Gwm45, and Dlinked on a stop the sweep closed), or worked late (Gon20).
      for (const key of ["Gwm45", "Dlinked", "Gon20"]) {
        rejected((await h.sync("MR1", [visitItem(await lateTarget(key), {}, { occurred_at: istAt(yesterday, "18:00:00") })]))[0]!, "TARGET_ALREADY_CLOSED");
      }
      const [visits] = await owner<{ n: number }>("SELECT count(*)::int AS n FROM public.visits WHERE route_plan_id = $1", [lateRoute]);
      assert.equal(visits!.n, 6);
    });
  });

  describe("Fix 2: chemist audit clock guard (parity with the doctor form)", () => {
    it("the shared schema accepts a backwards phone clock on a chemist audit", () => {
      const parsed = ChemistAuditExecutionSchema.safeParse(chemistForm({ formOpenedAt: iso(-100), formSubmittedAt: iso(-200) }));
      assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    });

    it("submitted before opened: accepted, 0 s, CLOCK_NEGATIVE_DURATION instead of AQ-3, Q = 0.3", async () => {
      const item = visitItem(await h.targetOf("MR1_TODAY", "Chdnm"), { chemistAuditExecution: chemistForm({ formOpenedAt: iso(-100), formSubmittedAt: iso(-200) }) });
      accepted((await h.sync("MR1", [item]))[0]!);
      const [audit] = await owner<Json>("SELECT * FROM public.chemist_visit_audits WHERE client_event_id = $1", [item.client_uuid]);
      assert.equal(audit!.form_duration_sec, 0);
      assert.equal(Number(audit!.quality_multiplier_q), CLOCK_TAMPER_Q);
      assert.deepEqual(audit!.quarantine_reasons, [QUALITY_REASONS.CLOCK_NEGATIVE_DURATION]);
      assert.equal(audit!.is_quarantined, false);
      assert.equal((await targetRow(await h.targetOf("MR1_TODAY", "Chdnm"))).status, "ON_SITE");
      assert.equal((await reliabilityOf("MR1"))!.breakdown_json.clockTamperCount, 1);
    });

    it("a form stamped more than 5 min ahead of the server: accepted, CLOCK_SKEW_FUTURE, Q = 0.3, R penalised", async () => {
      const item = visitItem(await h.targetOf("MR1_TODAY", "Chon"), { chemistAuditExecution: chemistForm({ formOpenedAt: iso(15 * 60), formSubmittedAt: iso(15 * 60 + 120) }) });
      accepted((await h.sync("MR1", [item]))[0]!);
      const [audit] = await owner<Json>("SELECT * FROM public.chemist_visit_audits WHERE client_event_id = $1", [item.client_uuid]);
      assert.equal(audit!.form_duration_sec, 120);
      assert.equal(Number(audit!.quality_multiplier_q), CLOCK_TAMPER_Q);
      assert.deepEqual(audit!.quarantine_reasons, [QUALITY_REASONS.CLOCK_SKEW_FUTURE]);
      const breakdown = (await reliabilityOf("MR1"))!.breakdown_json;
      assert.equal(breakdown.clockTamperCount, 2);
      assert.ok(breakdown.penalties.clockTamper > 0, JSON.stringify(breakdown));
    });
  });

  describe("Fix 3: a product retired mid-day never drops a queued offline visit", () => {
    it("still refuses an unknown product UUID and a product retired before the route day began", async () => {
      const unknown = "00000000-0000-4000-8000-000000000000";
      const gfar = await h.targetOf("MR1_TODAY", "Gfar");
      const doctorWith = (over: Json) => visitItem(gfar, { doctorVisitExecution: doctorForm(1, stageAnswers(1, 2), over) });
      rejected((await h.sync("MR1", [doctorWith({ productsDetailedIds: [unknown] })]))[0]!, "VALIDATION_FAILED");
      rejected((await h.sync("MR1", [doctorWith({ samplesGiven: [{ productId: unknown, units: 1 }] })]))[0]!, "VALIDATION_FAILED");

      const [old] = await owner<{ id: string }>(
        "INSERT INTO public.products (name, packaging, is_active, updated_at) VALUES ('Retired Long Ago', 'Strip of 10', false, now() - interval '3 days') RETURNING id",
      );
      rejected((await h.sync("MR1", [doctorWith({ productsDetailedIds: [old!.id] })]))[0]!, "VALIDATION_FAILED");
      assert.equal((await targetRow(gfar)).status, "PLANNED");

      const clnk = await h.targetOf("MR1_TODAY", "Clnk");
      const unknownShelf = visitItem(clnk, {
        chemistAuditExecution: chemistForm({
          linkedDoctorRcpa: [{ doctorId: h.ent.Dlinked, writesDravya: "REGULARLY" }],
          shelfStocks: [{ productId: unknown, status: "IN_STOCK" }],
        }),
      });
      rejected((await h.sync("MR1", [unknownShelf]))[0]!, "VALIDATION_FAILED");
      assert.equal((await targetRow(clnk)).status, "PLANNED");
    });

    it("syncs a doctor visit, samples, dispensing POB + clinic stock and a chemist shelf audit for a product retired before sync", async () => {
      const [product] = await owner<{ id: string }>(
        "INSERT INTO public.products (name, packaging, default_competitors) VALUES ('Retired Midday 10', 'Strip of 10', '[\"Rival X\"]'::jsonb) RETURNING id",
      );
      const retired = product!.id;
      const preset = toCompetitorPresetOptionCode("Rival X");
      // Gon50 is due Visit 3, so its Visit 3 below is in sequence.
      await owner("UPDATE public.doctors SET completed_visit_stage = 2 WHERE id = $1", [h.ent.Gon50]);
      const doctorItem = visitItem(await h.targetOf("MR1_TODAY", "Gon50"), {
        doctorVisitExecution: doctorForm(3, stageAnswers(3, 1, { V3_Q1: { questionCode: "V3_Q1", optionCode: preset, sourceTag: "DOCTOR_SAID" } }), {
          productsDetailedIds: [retired],
          samplesGiven: [{ productId: retired, units: 2 }],
        }),
      });
      const pobItem = visitItem(await h.targetOf("MR1_TODAY", "Qz5"), {
        doctorVisitExecution: doctorForm(1, stageAnswers(1, 1), {
          productsDetailedIds: [retired],
          dispensingPobAmountInr: 1800,
          dispensingClinicStock: [{ productId: retired, status: "LOW", shelfUnits: 3 }],
        }),
      });
      const chemistItem = visitItem(await h.targetOf("MR1_TODAY", "Clnk"), {
        chemistAuditExecution: chemistForm({
          linkedDoctorRcpa: [{ doctorId: h.ent.Dlinked, writesDravya: "REGULARLY" }],
          shelfStocks: [{ productId: retired, status: "IN_STOCK", shelfUnits: 6 }],
          pobAmountInr: 900,
          pobAttributedDoctorIds: [h.ent.Dlinked],
        }),
      });

      // The CEO retires it after the visits were queued offline, through the real admin path (stamps updated_at).
      const off = h.ok(await h.call("CEO", "PATCH", `/api/products/${retired}`, { is_active: false })).product as Json;
      assert.equal(off.is_active, false);
      const listed = h.ok(await h.call("MR1", "GET", "/api/products?limit=100")).items as Json[];
      assert.equal(listed.some((p) => p.id === retired), false, "pickers never offer a retired product");

      for (const r of await h.sync("MR1", [doctorItem, pobItem, chemistItem])) accepted(r);
      const [doctorLog] = await owner<Json>("SELECT products_detailed_ids, samples_given FROM public.doctor_visit_logs WHERE client_event_id = $1", [doctorItem.client_uuid]);
      assert.deepEqual(doctorLog!.products_detailed_ids, [retired]);
      assert.deepEqual(doctorLog!.samples_given, [{ productId: retired, units: 2 }]);
      const [pobLog] = await owner<Json>(
        `SELECT l.dispensing_pob_amount_inr AS pob, s.product_id FROM public.doctor_visit_logs AS l
         JOIN public.chemist_shelf_stocks AS s ON s.doctor_visit_log_id = l.id WHERE l.client_event_id = $1`,
        [pobItem.client_uuid],
      );
      assert.deepEqual(pobLog, { pob: 1800, product_id: retired });
      const [shelf] = await owner<Json>(
        `SELECT a.pob_amount_inr AS pob, s.product_id FROM public.chemist_visit_audits AS a
         JOIN public.chemist_shelf_stocks AS s ON s.chemist_audit_id = a.id WHERE a.client_event_id = $1`,
        [chemistItem.client_uuid],
      );
      assert.deepEqual(shelf, { pob: 900, product_id: retired });
    });
  });
});
