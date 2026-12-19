import "./support/quiet.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  DoctorBundleMetadataSchema,
  getQuestionsForStage,
  LaunchSurveySummarySchema,
  NOT_OBSERVED_OPTION_CODE,
  ProductCatalogItemSchema,
  QUESTION_BANK_VERSION,
  toCompetitorPresetOptionCode,
  type Question,
} from "@dravya/shared";
import { bootCheck } from "../src/db/boot-check.ts";
import { isClonedAnswerSet } from "../src/routes/execution-gates.ts";
import { createFieldHarness, iso, visitItem, type Harness, type Json } from "./support/field-harness.ts";

const EXECUTION_TABLES = [
  "doctor_visit_logs", "doctor_visit_answers", "chemist_visit_audits", "chemist_doctor_rcpa",
  "chemist_shelf_stocks", "launch_surveys", "chemist_survey_responses",
] as const;

/** Real options a test can pick without extra text or a WhatsApp number. */
const plainOptions = (q: Question) =>
  q.options.filter((o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp);

/** The five answers of a stage; `variant` picks a different real option per question, `over` replaces single answers. */
const stageAnswers = (stage: number, variant = 0, over: Record<string, Json> = {}): Json[] =>
  getQuestionsForStage(stage).map((q) => {
    const options = plainOptions(q);
    return over[q.code] ?? { questionCode: q.code, optionCode: options[variant % options.length]!.code, sourceTag: "SAW_MYSELF" };
  });

/**
 * Step 4.5 Pass 4.5A-2: migration 0018, structured visit execution through POST /api/sync/batch (instant quality
 * gates AQ-3 / AQ-1 / CX / CV-2) and GET /api/morning-bundle, over real Express HTTP against PGlite with forced RLS.
 * One scenario runs top to bottom on MR1's route, so each test builds on the state left by the previous one.
 */
describe("visit execution: migration 0018, sync ingestion, quality gates, morning bundle (HTTP + PGlite)", () => {
  let h: Harness;
  let gon20Item: Json;
  let surveyId: string;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const sync: Harness["sync"] = (who, items) => h.sync(who, items);
  const target = (key: string) => h.targetOf("MR1_TODAY", key);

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
    formOpenedAt: iso(-200),
    formSubmittedAt: iso(-100),
    ...over,
  });
  const doctorVisit = async (key: string, form: Json) => visitItem(await target(key), { doctorVisitExecution: form });
  const chemistVisit = async (key: string, form: Json) => visitItem(await target(key), { chemistAuditExecution: form });

  const stageOf = async (key: string) =>
    (await owner<{ s: number }>("SELECT completed_visit_stage AS s FROM public.doctors WHERE id = $1", [h.ent[key]]))[0]!.s;
  /** The doctors are due `stage + 1`, so a form for that stage is in sequence. */
  const seedStage = (keys: readonly string[], stage: number) =>
    owner("UPDATE public.doctors SET completed_visit_stage = $2 WHERE id = ANY($1::uuid[])", [keys.map((key) => h.ent[key]), stage]);
  const findLog = async (clientUuid: string) =>
    (await owner<Json>("SELECT * FROM public.doctor_visit_logs WHERE client_event_id = $1", [clientUuid]))[0];
  const logOf = async (clientUuid: string) => {
    const log = await findLog(clientUuid);
    assert.ok(log, `missing doctor_visit_log ${clientUuid}`);
    return log;
  };
  const answersOf = (logId: string) =>
    owner<Json>("SELECT * FROM public.doctor_visit_answers WHERE visit_log_id = $1 ORDER BY question_code", [logId]);
  const targetStatus = async (key: string) =>
    (await owner<{ s: string }>("SELECT status::text AS s FROM public.route_stop_targets WHERE id = $1", [await target(key)]))[0]!.s;

  before(async () => {
    h = await createFieldHarness();
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
    await owner("UPDATE public.products SET category = 'Analgesics', default_competitors = $2::jsonb WHERE id = $1", [
      h.ids.P1, JSON.stringify(["Dolo 650", "Calpol"]),
    ]);
    await owner("UPDATE public.doctors SET is_dispensing = true WHERE id = $1", [h.ent.Qz5]);
    const [survey] = await owner<{ id: string }>(
      `INSERT INTO public.launch_surveys (title, product_name, category_name, area_ids, starts_at, ends_at)
       VALUES ('Cough syrup launch', 'Cough Syrup', 'Respiratory', $1::jsonb, now() - interval '1 day', now() + interval '7 days')
       RETURNING id`,
      [JSON.stringify([h.ids.BLR_A1, h.ids.BLR_A2])],
    );
    surveyId = survey!.id;
  });
  after(async () => {
    await h.close();
  });

  describe("migration 0018", () => {
    it("applies cleanly: boot check, forced RLS on all 7 tables, one-way quality triggers", async () => {
      await bootCheck({ db: h.database.db });
      const rls = await owner<{ relname: string; on: boolean }>(
        "SELECT relname, relrowsecurity AND relforcerowsecurity AS on FROM pg_class WHERE relname = ANY($1::text[]) AND relkind = 'r'",
        [EXECUTION_TABLES],
      );
      assert.equal(rls.length, EXECUTION_TABLES.length);
      for (const row of rls) assert.equal(row.on, true, row.relname);
      const [doctor] = await owner<{ s: number }>("SELECT completed_visit_stage AS s FROM public.doctors WHERE id = $1", [h.ent.Gon20]);
      assert.equal(doctor!.s, 0);
    });

    it("AQ-1 clone matching: 5/5 observed answers only; NOT_OBSERVED is never a match", () => {
      const set = (codes: Record<string, string>) =>
        Object.fromEntries(Object.entries(codes).map(([k, optionCode]) => [k, { optionCode, otherText: "" }]));
      const base = { A: "1", B: "2", C: "3", D: "4", E: "5" };
      assert.equal(isClonedAnswerSet(set(base), set({ ...base })), true);
      assert.equal(isClonedAnswerSet(set(base), set({ ...base, E: NOT_OBSERVED_OPTION_CODE })), false);
      assert.equal(isClonedAnswerSet(set({ ...base, E: NOT_OBSERVED_OPTION_CODE }), set({ ...base, E: NOT_OBSERVED_OPTION_CODE })), false);
      assert.equal(isClonedAnswerSet(set(base), set({ ...base, E: "9" })), false);
    });
  });

  describe("doctor MET ingestion", () => {
    it("saves the Core Block + 5 normalized answers and advances completed_visit_stage 0 -> 1; a replay is idempotent", async () => {
      gon20Item = await doctorVisit("Gon20", doctorForm(1, stageAnswers(1, 0), { samplesGiven: [{ productId: h.ids.P2, units: 2 }] }));
      accepted((await sync("MR1", [gon20Item]))[0]!);

      const log = await logOf(gon20Item.client_uuid);
      assert.ok(log);
      assert.equal(log.outcome, "MET");
      assert.equal(log.visit_stage, 1);
      assert.equal(log.mr_id, h.uid("MR1"));
      assert.equal(log.route_plan_id, h.route.MR1_TODAY);
      assert.equal(log.time_spent, "THREE_TO_FIVE_MIN");
      assert.equal(log.evidence_ladder, 2);
      assert.equal(log.form_duration_sec, 100);
      assert.equal(Number(log.quality_multiplier_q), 1);
      assert.deepEqual(log.products_detailed_ids, [h.ids.P1]);
      assert.deepEqual(log.quarantine_reasons, []);

      const answers = await answersOf(log.id);
      assert.equal(answers.length, 5);
      assert.deepEqual(answers.map((a) => a.question_code), ["V1_Q1", "V1_Q2", "V1_Q3", "V1_Q4", "V1_Q5"]);
      for (const a of answers) {
        assert.equal(Number(a.source_weight_s), 0.9);
        assert.equal(Number(a.quality_multiplier_q), 1);
      }
      assert.equal(await stageOf("Gon20"), 1);

      accepted((await sync("MR1", [gon20Item]))[0]!);
      const [count] = await owner<{ n: number }>("SELECT count(*)::int AS n FROM public.doctor_visit_logs WHERE doctor_id = $1", [h.ent.Gon20]);
      assert.equal(count!.n, 1);
      assert.equal(await stageOf("Gon20"), 1);
    });

    it("rejects a doctor POB / clinic stock on a non-dispensing doctor (nothing is written) and accepts it on a dispensing one", async () => {
      const pobForm = doctorForm(1, stageAnswers(1, 1), {
        dispensingPobAmountInr: 2500,
        dispensingClinicStock: [{ productId: h.ids.P1, status: "LOW", shelfUnits: 4 }],
      });
      const refused = await doctorVisit("Gon50", pobForm);
      rejected((await sync("MR1", [refused]))[0]!, "VALIDATION_FAILED");
      assert.equal(await findLog(refused.client_uuid), undefined);
      assert.equal(await targetStatus("Gon50"), "PLANNED");

      const onlyStock = await doctorVisit("Gon50", doctorForm(1, stageAnswers(1, 1), { dispensingClinicStock: [{ productId: h.ids.P1, status: "LOW" }] }));
      rejected((await sync("MR1", [onlyStock]))[0]!, "VALIDATION_FAILED");

      const dispensing = await doctorVisit("Qz5", pobForm);
      accepted((await sync("MR1", [dispensing]))[0]!);
      const log = await logOf(dispensing.client_uuid);
      assert.equal(log.dispensing_pob_amount_inr, 2500);
      const stock = await owner<Json>("SELECT product_id, status, shelf_units FROM public.chemist_shelf_stocks WHERE doctor_visit_log_id = $1", [log.id]);
      assert.deepEqual(stock, [{ product_id: h.ids.P1, status: "LOW", shelf_units: 4 }]);
      assert.equal(await stageOf("Qz5"), 1);
    });

    it("refuses forms that do not fit the target, unknown products / presets and malformed forms; legacy payloads still work", async () => {
      const onChemist = await chemistVisit("Chdnm", {});
      onChemist.payload = { ...onChemist.payload, chemistAuditExecution: undefined, doctorVisitExecution: doctorForm(1, stageAnswers(1, 2)) };
      rejected((await sync("MR1", [onChemist]))[0]!, "VALIDATION_FAILED");

      const malformed = await doctorVisit("Gfar", { ...doctorForm(1, stageAnswers(1, 2)), unexpected: true });
      rejected((await sync("MR1", [malformed]))[0]!, "VALIDATION_FAILED");

      const unknownProduct = await doctorVisit("Gfar", doctorForm(1, stageAnswers(1, 2), { productsDetailedIds: ["00000000-0000-4000-8000-000000000000"] }));
      rejected((await sync("MR1", [unknownProduct]))[0]!, "VALIDATION_FAILED");

      const badPreset = await doctorVisit(
        "Gfar",
        doctorForm(3, stageAnswers(3, 1, { V3_Q1: { questionCode: "V3_Q1", optionCode: toCompetitorPresetOptionCode("Not In Catalog"), sourceTag: "DOCTOR_SAID" } })),
      );
      rejected((await sync("MR1", [badPreset]))[0]!, "VALIDATION_FAILED");
      assert.equal(await targetStatus("Gfar"), "PLANNED");

      const legacy = visitItem(await target("Sok"));
      accepted((await sync("MR1", [legacy]))[0]!);
      assert.equal(await findLog(legacy.client_uuid), undefined);
      assert.equal(await targetStatus("Sok"), "ON_SITE");
    });
  });

  describe("instant quality gates", () => {
    it("AQ-3: a profiling form under 20 s keeps the visit but drops Q to 0.3", async () => {
      await seedStage(["Gwm45"], 3);
      const item = await doctorVisit("Gwm45", doctorForm(4, stageAnswers(4, 0), { formOpenedAt: iso(-115), formSubmittedAt: iso(-100) }));
      accepted((await sync("MR1", [item]))[0]!);
      const log = await logOf(item.client_uuid);
      assert.equal(log.form_duration_sec, 15);
      assert.equal(Number(log.quality_multiplier_q), 0.3);
      assert.deepEqual(log.quarantine_reasons, ["AQ_3_SPEED_ENTRY"]);
      assert.equal(log.is_quarantined, false);
      for (const a of await answersOf(log.id)) assert.equal(Number(a.quality_multiplier_q), 0.3);
      assert.equal(await stageOf("Gwm45"), 4);
    });

    it("AQ-1: a pair of same-day 5/5 look-alikes stays clean; the third quarantines all three at Q = 0", async () => {
      await seedStage(["Gwmns", "Gdnm45", "Gdnmns"], 1);
      const first = await doctorVisit("Gwmns", doctorForm(2, stageAnswers(2, 0)));
      accepted((await sync("MR1", [first]))[0]!);
      const clone = await doctorVisit("Gdnm45", doctorForm(2, stageAnswers(2, 0)));
      accepted((await sync("MR1", [clone]))[0]!);
      for (const item of [first, clone]) assert.equal((await logOf(item.client_uuid)).is_quarantined, false);
      assert.equal(await stageOf("Gwmns"), 2);
      assert.equal(await stageOf("Gdnm45"), 2);

      const third = await doctorVisit("Gdnmns", doctorForm(2, stageAnswers(2, 0)));
      accepted((await sync("MR1", [third]))[0]!);

      for (const item of [first, clone, third]) {
        const log = await logOf(item.client_uuid);
        assert.equal(log.is_quarantined, true, item.client_uuid);
        assert.equal(Number(log.quality_multiplier_q), 0);
        assert.deepEqual(log.quarantine_reasons, ["AQ_1_CLONED_ANSWERS"]);
        for (const a of await answersOf(log.id)) {
          assert.equal(a.is_quarantined, true);
          assert.equal(Number(a.quality_multiplier_q), 0);
        }
      }
      // The 0018 trigger only advances at insert: the first two keep Visit 2, the form that completed the group does not.
      assert.equal(await stageOf("Gwmns"), 2);
      assert.equal(await stageOf("Gdnm45"), 2);
      assert.equal(await stageOf("Gdnmns"), 1, "the quarantined form never advanced past the seeded Visit 1");
    });

    it("CX: captures the WhatsApp number; CX_6 is a silent SOFT_NUDGE coaching code that never lowers Q", async () => {
      await seedStage(["Qz3"], 7);
      const answers = stageAnswers(8, 0, {
        V8_Q1: { questionCode: "V8_Q1", optionCode: "WHATSAPP", sourceTag: "DOCTOR_SAID", capturedWhatsappNumber: "+919876543210" },
        V8_Q4: { questionCode: "V8_Q4", optionCode: "CLEARLY_WARMING_UP", sourceTag: "MY_IMPRESSION" },
        V8_Q5: { questionCode: "V8_Q5", optionCode: "TENSE_DIFFICULT", sourceTag: "MY_IMPRESSION" },
      });
      const item = await doctorVisit("Qz3", doctorForm(8, answers));
      assert.deepEqual((await sync("MR1", [item]))[0], { client_uuid: item.client_uuid, status: "ACCEPTED" });

      const [doctor] = await owner<{ whatsapp_number: string }>("SELECT whatsapp_number FROM public.doctors WHERE id = $1", [h.ent.Qz3]);
      assert.equal(doctor!.whatsapp_number, "+919876543210");

      const log = await logOf(item.client_uuid);
      assert.equal(Number(log.quality_multiplier_q), 1);
      assert.equal(log.is_quarantined, false);
      assert.deepEqual(log.quarantine_reasons, []);
      const byCode = Object.fromEntries((await answersOf(log.id)).map((a) => [a.question_code, a]));
      for (const code of ["V8_Q4", "V8_Q5"]) assert.equal(Number(byCode[code]!.source_weight_s), 0.4, code);
      for (const code of ["V8_Q1", "V8_Q2", "V8_Q3", "V8_Q4", "V8_Q5"]) {
        // The number was captured on this form, so CX_8 does not fire; CX_6 is recorded on both of its answers.
        assert.deepEqual(byCode[code]!.conflict_codes, code === "V8_Q4" || code === "V8_Q5" ? ["CX_6"] : [], code);
        assert.equal(Number(byCode[code]!.quality_multiplier_q), 1, code);
        assert.equal(byCode[code]!.is_quarantined, false, code);
      }
      assert.equal(await stageOf("Qz3"), 8);
    });

    it("Did Not Meet: REFUSED_TO_MEET logs evidence_ladder = 0 at the due stage without advancing it", async () => {
      const item = visitItem(await target("Qz2"), {
        status: "DID_NOT_MEET",
        met: false,
        did_not_meet_reason: "Doctor refused to meet today",
        didNotMeetDetails: { category: "REFUSED_TO_MEET", reasonCode: "DOCTOR_REFUSED" },
      });
      accepted((await sync("MR1", [item]))[0]!);
      const log = await logOf(item.client_uuid);
      assert.equal(log.outcome, "REFUSED_TO_MEET");
      assert.equal(log.evidence_ladder, 0);
      assert.equal(log.visit_stage, 1);
      assert.equal(log.did_not_meet_reason_code, "DOCTOR_REFUSED");
      assert.equal(await stageOf("Qz2"), 0);

      const metWithDetails = visitItem(await target("Qz4"), { didNotMeetDetails: { category: "NOT_AVAILABLE", reasonCode: "ON_LEAVE" } });
      rejected((await sync("MR1", [metWithDetails]))[0]!, "VALIDATION_FAILED");
    });

    it("an MR can neither lift a quarantine / raise Q nor write completed_visit_stage directly", async () => {
      const [log] = await owner<{ id: string }>("SELECT id FROM public.doctor_visit_logs WHERE doctor_id = $1", [h.ent.Gwmns]);
      await h.dbRejects(
        h.as("MR1", (c) => c.query("UPDATE public.doctor_visit_logs SET is_quarantined = false WHERE id = $1", [log!.id])),
        "42501",
        "QUALITY_FLAGS_ONE_WAY",
      );
      await h.dbRejects(
        h.as("MR1", (c) => c.query("UPDATE public.doctor_visit_answers SET quality_multiplier_q = 1 WHERE visit_log_id = $1", [log!.id])),
        "42501",
        "QUALITY_FLAGS_ONE_WAY",
      );
      await h.dbRejects(
        h.as("MR1", (c) => c.query("UPDATE public.doctors SET completed_visit_stage = 9 WHERE id = $1", [h.ent.Gon20])),
        "42501",
        /permission denied/,
      );
    });
  });

  describe("chemist MET audit + CV-2", () => {
    it("saves the audit, prescription check, shelf stock, POB attribution and survey, then quarantines a false V3_Q5 claim", async () => {
      await seedStage(["Dlinked"], 2);
      const claim = await doctorVisit(
        "Dlinked",
        doctorForm(3, stageAnswers(3, 0, {
          V3_Q1: { questionCode: "V3_Q1", optionCode: toCompetitorPresetOptionCode("dolo 650"), sourceTag: "DOCTOR_SAID" },
          V3_Q5: { questionCode: "V3_Q5", optionCode: "YES_REGULARLY", sourceTag: "DOCTOR_SAID" },
        })),
      );
      accepted((await sync("MR1", [claim]))[0]!);
      const [before] = await owner<Json>(
        "SELECT is_quarantined, conflict_codes FROM public.doctor_visit_answers WHERE doctor_id = $1 AND question_code = 'V3_Q5'",
        [h.ent.Dlinked],
      );
      assert.equal(before!.is_quarantined, false);

      const audit = {
        linkedDoctorRcpa: [{ doctorId: h.ent.Dlinked, writesDravya: "NOT_SEEN" }],
        topCompetitorBrand: "Dolo 650",
        competitorIssue: "PRICE_HIKE",
        shelfStocks: [
          { productId: h.ids.P1, status: "NEVER_STOCKED" },
          { productId: h.ids.P2, status: "OUT_OF_STOCK", shelfUnits: 0 },
        ],
        dravyaCounterIssue: "DISTRIBUTOR_DELAY",
        pobAmountInr: 1500,
        pobAttributedDoctorIds: [h.ent.Dlinked],
        launchSurveyResponse: { surveyId, categoryMovement: "MODERATE", leadingBrand: "Benadryl", salesDriver: "DOCTOR_RX", stockingInterest: "IF_DOCTOR_PRESCRIBES" },
        formOpenedAt: iso(-200),
        formSubmittedAt: iso(-100),
      };
      // A linked chemist must report on its doctors; a doctor that is not linked cannot be credited.
      rejected((await sync("MR1", [await chemistVisit("Clnk", { ...audit, linkedDoctorRcpa: [] })]))[0]!, "VALIDATION_FAILED");
      rejected((await sync("MR1", [await chemistVisit("Clnk", { ...audit, pobAttributedDoctorIds: [h.ent.Gon20] })]))[0]!, "VALIDATION_FAILED");

      const item = await chemistVisit("Clnk", audit);
      accepted((await sync("MR1", [item]))[0]!);
      const [row] = await owner<Json>("SELECT * FROM public.chemist_visit_audits WHERE client_event_id = $1", [item.client_uuid]);
      assert.equal(row!.outcome, "MET");
      assert.equal(row!.pob_amount_inr, 1500);
      assert.deepEqual(row!.pob_attributed_doctor_ids, [h.ent.Dlinked]);
      assert.equal(Number(row!.quality_multiplier_q), 1);
      const rcpa = await owner<Json>("SELECT doctor_id, writes_dravya FROM public.chemist_doctor_rcpa WHERE chemist_audit_id = $1", [row!.id]);
      assert.deepEqual(rcpa, [{ doctor_id: h.ent.Dlinked, writes_dravya: "NOT_SEEN" }]);
      const [stock] = await owner<{ n: number }>("SELECT count(*)::int AS n FROM public.chemist_shelf_stocks WHERE chemist_audit_id = $1", [row!.id]);
      assert.equal(stock!.n, 2);
      const surveys = await owner<Json>("SELECT chemist_audit_id, leading_brand FROM public.chemist_survey_responses WHERE survey_id = $1 AND chemist_id = $2", [
        surveyId, h.ent.Clnk,
      ]);
      assert.deepEqual(surveys, [{ chemist_audit_id: row!.id, leading_brand: "Benadryl" }]);

      const [after] = await owner<Json>(
        "SELECT is_quarantined, quality_multiplier_q, conflict_codes FROM public.doctor_visit_answers WHERE doctor_id = $1 AND question_code = 'V3_Q5'",
        [h.ent.Dlinked],
      );
      assert.equal(after!.is_quarantined, true);
      assert.equal(Number(after!.quality_multiplier_q), 0);
      assert.deepEqual(after!.conflict_codes, ["CV_2_CHEMIST_CONTRADICTION"]);
    });

    it("never stores a second survey response for the same shop, and speed-taps an audit under 10 s", async () => {
      const [seeded] = await owner<{ id: string }>(
        `INSERT INTO public.chemist_visit_audits
           (client_event_id, route_plan_id, chemist_id, mr_id, outcome, top_competitor_brand, competitor_issue, dravya_counter_issue)
         VALUES ('seeded-earlier-audit', $1, $2, $3, 'MET', 'Calpol', 'NONE', 'NONE') RETURNING id`,
        [h.route.MR1_TODAY, h.ent.Chon, h.uid("MR1")],
      );
      await owner(
        `INSERT INTO public.chemist_survey_responses (survey_id, chemist_audit_id, chemist_id, category_movement, leading_brand, sales_driver, stocking_interest)
         VALUES ($1, $2, $3, 'SLOW', 'Corex', 'CHEMIST_PUSH', 'NEEDS_SCHEME')`,
        [surveyId, seeded!.id, h.ent.Chon],
      );

      const item = await chemistVisit("Chon", {
        linkedDoctorRcpa: [],
        topCompetitorBrand: "Calpol",
        competitorIssue: "NONE",
        shelfStocks: [{ productId: h.ids.P1, status: "IN_STOCK", shelfUnits: 12 }],
        dravyaCounterIssue: "NONE",
        launchSurveyResponse: { surveyId, categoryMovement: "FAST_MOVING", leadingBrand: "Benadryl", salesDriver: "BOTH", stockingInterest: "READY_NOW" },
        formOpenedAt: iso(-109),
        formSubmittedAt: iso(-100),
      });
      accepted((await sync("MR1", [item]))[0]!);
      const [audit] = await owner<Json>("SELECT * FROM public.chemist_visit_audits WHERE client_event_id = $1", [item.client_uuid]);
      assert.equal(audit!.form_duration_sec, 9);
      assert.equal(Number(audit!.quality_multiplier_q), 0.3);
      assert.deepEqual(audit!.quarantine_reasons, ["AQ_3_SPEED_ENTRY"]);
      const responses = await owner<Json>("SELECT chemist_audit_id, leading_brand FROM public.chemist_survey_responses WHERE survey_id = $1 AND chemist_id = $2", [
        surveyId, h.ent.Chon,
      ]);
      assert.deepEqual(responses, [{ chemist_audit_id: seeded!.id, leading_brand: "Corex" }]);
    });

    it("a chemist Did Not Meet is recorded as a DID_NOT_MEET audit", async () => {
      const item = visitItem(await target("Chdnm"), {
        status: "DID_NOT_MEET",
        met: false,
        did_not_meet_reason: "Shop shut",
        didNotMeetDetails: { category: "NOT_AVAILABLE", reasonCode: "SHOP_CLOSED" },
      });
      accepted((await sync("MR1", [item]))[0]!);
      const [audit] = await owner<Json>("SELECT outcome, did_not_meet_reason_code FROM public.chemist_visit_audits WHERE client_event_id = $1", [item.client_uuid]);
      assert.deepEqual(audit, { outcome: "DID_NOT_MEET", did_not_meet_reason_code: "SHOP_CLOSED" });
    });
  });

  describe("GET /api/morning-bundle", () => {
    it("returns the catalog, the MR's live surveys with completed chemists and per-doctor stage metadata (MR only)", async () => {
      const body = h.ok(await h.call("MR1", "GET", "/api/morning-bundle"));

      const products = body.products as Json[];
      assert.equal(products.length, 16);
      for (const p of products) ProductCatalogItemSchema.parse(p);
      assert.deepEqual(products.find((p) => p.id === h.ids.P1), {
        id: h.ids.P1,
        name: "Paracetamol 650",
        category: "Analgesics",
        defaultCompetitors: ["Dolo 650", "Calpol"],
        productCode: null,
        dosageForm: null,
        therapyArea: null,
        secondaryTherapyAreas: [],
        composition: null,
        tagline: null,
        highlights: [],
        indications: [],
        specialtyPitches: [],
        usageDirections: null,
        imageUrl: null,
        displayOrder: 100,
      });
      assert.equal(products.find((p) => p.id === h.ids.P2)!.category, "General");
      const exa = products.find((p) => p.productCode === "EXAP");
      assert.equal(exa?.therapyArea, "Gastro");
      assert.deepEqual(exa?.secondaryTherapyAreas, ["Gynaecology"]);
      assert.equal((exa?.specialtyPitches as Json[] | undefined)?.length, 2);
      assert.equal(typeof exa?.usageDirections, "string");

      const surveys = body.launchSurveys as Json[];
      assert.equal(surveys.length, 1);
      const survey = LaunchSurveySummarySchema.parse(surveys[0]);
      assert.equal(survey.id, surveyId);
      assert.deepEqual(survey.areaIds, [h.ids.BLR_A1], "only the MR's own Areas are listed");
      assert.deepEqual([...survey.completedChemistIds].sort(), [h.ent.Chon, h.ent.Clnk].sort());

      const doctors = body.doctors as Record<string, Json>;
      for (const meta of Object.values(doctors)) DoctorBundleMetadataSchema.parse(meta);
      assert.deepEqual(doctors[h.ent.Gon20!], { completedVisitStage: 1, isDispensingDoctor: false, hasWhatsappNumber: false });
      assert.deepEqual(doctors[h.ent.Qz5!], { completedVisitStage: 1, isDispensingDoctor: true, hasWhatsappNumber: false });
      assert.deepEqual(doctors[h.ent.Qz3!], { completedVisitStage: 8, isDispensingDoctor: false, hasWhatsappNumber: true });
      assert.equal(doctors[h.ent.Do2!], undefined, "another MR's territory is never included");

      h.fails(await h.call("ASM1", "GET", "/api/morning-bundle"), 403, "FORBIDDEN");
    });
  });

  describe("home KPI and stop status after a mobile-shaped VISIT_SUBMISSION", () => {
    const summary = async () => h.ok(await h.call("MR1", "GET", `/api/reports/mr-summary?from=${h.today}&to=${h.today}`));
    const stopStatus = async (key: string) =>
      (
        await owner<{ s: string }>(
          `SELECT s.status::text AS s
             FROM public.route_plan_stops AS s
             JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
            WHERE t.id = $1`,
          [await target(key)],
        )
      )[0]!.s;

    it("a doctor MET and a doctor Did Not Meet move the target, complete the stop, and move Doctor / Month visit counts", async () => {
      const before = (await summary()).totals as Json;
      const met = await doctorVisit("Eod1", doctorForm(1, stageAnswers(1, 4)));
      accepted((await sync("MR1", [met]))[0]!);
      const missed = visitItem(await target("Eod2"), {
        status: "DID_NOT_MEET",
        met: false,
        did_not_meet_reason: "In surgery",
        didNotMeetDetails: { category: "NOT_AVAILABLE", reasonCode: "DOCTOR_IN_SURGERY" },
      });
      accepted((await sync("MR1", [missed]))[0]!);

      assert.equal(await targetStatus("Eod1"), "ON_SITE");
      assert.equal(await targetStatus("Eod2"), "DID_NOT_MEET");
      assert.equal(await stopStatus("Eod1"), "COMPLETED");
      assert.equal(await stopStatus("Eod2"), "COMPLETED");
      assert.equal(await targetStatus("Clnk"), "ON_SITE");
      assert.equal(await targetStatus("Chdnm"), "DID_NOT_MEET");

      const after = (await summary()).totals as Json;
      assert.equal(after.completed, (before.completed as number) + 1, "only the met visit increments completed");
      assert.equal(after.did_not_meet, (before.did_not_meet as number) + 1);

      const routes = h.ok(await h.call("MR1", "GET", `/api/routes?from=${h.today}&to=${h.today}`));
      const plan = (routes.items as Json[]).find((item) => item.id === h.route.MR1_TODAY);
      assert.ok(plan);
      assert.equal(plan.status, "PUBLISHED", "ACTIVE / COMPLETED are derived on the phone from route_started_at and closures");
      assert.equal(typeof plan.route_started_at, "string");
      const metTargets = (plan.stops as Json[]).flatMap((stop) => stop.targets as Json[]).filter(
        (row) => row.status === "ON_SITE" || row.status === "SUBMITTED_VIA_WATERMARK",
      );
      assert.equal(metTargets.length, after.completed);

      const gate = h.ok(await h.call("MR3", "GET", `/api/routes?from=${h.today}&to=${h.today}`));
      const shared = (gate.items as Json[])
        .flatMap((item) => item.stops as Json[])
        .find((stop) => (stop.targets as Json[]).filter((row) => row.target_type === "DOCTOR").length === 3);
      assert.ok(shared, "one physical stop can carry several doctors; the phone must list each of them");
    });

    it("a doctor form the schema rejects is VALIDATION_FAILED and leaves the target and the KPI untouched", async () => {
      const before = (await summary()).totals as Json;
      const bad = await doctorVisit("Dzero", { ...doctorForm(1, stageAnswers(1, 4)), notAField: true });
      rejected((await sync("MR1", [bad]))[0]!, "VALIDATION_FAILED");
      assert.equal(await targetStatus("Dzero"), "PLANNED");
      assert.equal(((await summary()).totals as Json).completed, before.completed);
    });
  });
});
