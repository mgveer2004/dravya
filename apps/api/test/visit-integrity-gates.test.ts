import "./support/quiet.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { QUESTION_BANK_VERSION, getQuestionsForStage, NOT_OBSERVED_OPTION_CODE, type Question } from "@dravya/shared";
import { checkFormClock, CLOCK_TAMPER_Q, QUALITY_REASONS } from "../src/routes/execution-gates.ts";
import { createFieldHarness, iso, visitItem, type Harness, type Json } from "./support/field-harness.ts";

const plainOptions = (q: Question) =>
  q.options.filter((o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp);

const stageAnswers = (stage: number, variant = 0): Json[] =>
  getQuestionsForStage(stage).map((q) => {
    const options = plainOptions(q);
    return { questionCode: q.code, optionCode: options[variant % options.length]!.code, sourceTag: "SAW_MYSELF" };
  });

/**
 * Step 5A Pass 5A-3: silent MOCK_GPS_DETECTED quarantine + clock-skew / negative-duration soft caps, over real Express
 * HTTP against PGlite with forced RLS. No new migrations — uses quarantine_reasons / is_quarantined / quality_multiplier_q.
 */
describe("visit integrity gates: mock GPS + clock skew (HTTP + PGlite)", () => {
  let h: Harness;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const accepted = (r: Json) => assert.equal(r.status, "ACCEPTED", JSON.stringify(r));

  const doctorForm = (stage: number, over: Json = {}): Json => ({
    questionBankVersion: QUESTION_BANK_VERSION,
    visitStage: stage,
    timeSpent: "THREE_TO_FIVE_MIN",
    evidenceLadder: 2,
    productsDetailedIds: [h.ids.P1],
    samplesGiven: [],
    nextStepAgreed: "FOLLOW_UP_VISIT",
    answers: stageAnswers(stage),
    formOpenedAt: iso(-200),
    formSubmittedAt: iso(-100),
    ...over,
  });
  const doctorVisit = async (routeKey: string, key: string, form: Json, payload: Json = {}) =>
    visitItem(await h.targetOf(routeKey, key), { doctorVisitExecution: form, ...payload });

  const logOf = async (clientUuid: string) => {
    const log = (await owner<Json>("SELECT * FROM public.doctor_visit_logs WHERE client_event_id = $1", [clientUuid]))[0];
    assert.ok(log, `missing doctor_visit_log ${clientUuid}`);
    return log;
  };
  const answersOf = (logId: string) =>
    owner<Json>("SELECT is_quarantined, quality_multiplier_q::float8 AS q FROM public.doctor_visit_answers WHERE visit_log_id = $1", [logId]);
  const stageOf = async (key: string) =>
    (await owner<{ s: number }>("SELECT completed_visit_stage AS s FROM public.doctors WHERE id = $1", [h.ent[key]]))[0]!.s;
  const reliabilityOf = async (who: string) =>
    (await owner<Json>("SELECT reliability_r::float8 AS r, total_visits_evaluated, breakdown_json FROM public.mr_reliability_scores WHERE mr_id = $1", [
      h.uid(who),
    ]))[0];
  /** The doctor is due `stage + 1`, so a form for that stage is in sequence. */
  const seedStage = (key: string, stage: number) =>
    owner("UPDATE public.doctors SET completed_visit_stage = $2 WHERE id = $1", [h.ent[key], stage]);

  before(async () => {
    h = await createFieldHarness();
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
    h.ok(await h.call("MR3", "POST", `/api/routes/${h.route.MR3_TODAY}/start`, {}));
    await seedStage("Dzero2", 1);
    await seedStage("Sok", 2);
    await seedStage("Sdiv", 3);
  });
  after(async () => {
    await h.close();
  });

  describe("checkFormClock (pure)", () => {
    const now = Date.parse("2026-12-15T12:00:00.000Z");

    it("allows offline past timestamps and multi-hour waiting-room drafts", () => {
      assert.deepEqual(
        checkFormClock({ formOpenedAt: new Date(now - 4 * 3600_000 - 200_000).toISOString(), formSubmittedAt: new Date(now - 4 * 3600_000).toISOString() }, now),
        { futureDated: false, negativeDuration: false },
      );
      assert.deepEqual(
        checkFormClock({ formOpenedAt: new Date(now - 2 * 3600_000).toISOString(), formSubmittedAt: new Date(now - 60_000).toISOString() }, now),
        { futureDated: false, negativeDuration: false },
      );
    });

    it("flags future stamps beyond +5 min and negative durations", () => {
      assert.deepEqual(
        checkFormClock({ formOpenedAt: new Date(now + 15 * 60_000).toISOString(), formSubmittedAt: new Date(now + 15 * 60_000 + 120_000).toISOString() }, now),
        { futureDated: true, negativeDuration: false },
      );
      assert.deepEqual(
        checkFormClock({ formOpenedAt: new Date(now - 60_000).toISOString(), formSubmittedAt: new Date(now - 120_000).toISOString() }, now),
        { futureDated: false, negativeDuration: true },
      );
    });
  });

  describe("silent mock-GPS quarantine", () => {
    it("accepts gpsMocked visits, quarantines log+answers at Q=0, freezes stage, and lowers MR R", async () => {
      const beforeStage = await stageOf("Dzero");
      const item = await doctorVisit("MR1_TODAY", "Dzero", doctorForm(1), { gpsMocked: true });
      accepted((await h.sync("MR1", [item]))[0]!);

      const log = await logOf(item.client_uuid);
      assert.equal(log.is_quarantined, true);
      assert.equal(Number(log.quality_multiplier_q), 0);
      assert.ok(log.quarantine_reasons.includes(QUALITY_REASONS.MOCK_GPS), JSON.stringify(log.quarantine_reasons));
      assert.equal(await stageOf("Dzero"), beforeStage, "quarantined MET must not advance completed_visit_stage");

      const answers = await answersOf(log.id);
      assert.ok(answers.length >= 5);
      for (const a of answers) {
        assert.equal(a.is_quarantined, true);
        assert.equal(a.q, 0);
      }

      const mr1 = await reliabilityOf("MR1");
      assert.ok(mr1, "post-sync rescore writes mr_reliability_scores");
      assert.equal(mr1.breakdown_json.mockGpsCount, 1);
      assert.equal(mr1.r, 0.5, "0.70 prior - 0.20 mock GPS");
    });
  });

  describe("clock-skew / negative-duration soft caps", () => {
    it("a normal 4-hour offline delay stays at Q = 1.000", async () => {
      // Stage 2 so AQ-1 cannot clone against the Stage 1 mock-GPS visit above.
      const item = await doctorVisit(
        "MR1_TODAY",
        "Dzero2",
        doctorForm(2, { formOpenedAt: iso(-4 * 3600 - 200), formSubmittedAt: iso(-4 * 3600) }),
      );
      accepted((await h.sync("MR1", [item]))[0]!);
      const log = await logOf(item.client_uuid);
      assert.equal(log.is_quarantined, false, JSON.stringify(log.quarantine_reasons));
      assert.equal(Number(log.quality_multiplier_q), 1);
      assert.deepEqual(log.quarantine_reasons, []);
      for (const a of await answersOf(log.id)) assert.equal(a.q, 1);
    });

    it("a normal 2-hour waiting-room draft stays at Q = 1.000", async () => {
      const item = await doctorVisit(
        "MR1_TODAY",
        "Sok",
        doctorForm(3, { formOpenedAt: iso(-2 * 3600), formSubmittedAt: iso(-100) }),
      );
      accepted((await h.sync("MR1", [item]))[0]!);
      const log = await logOf(item.client_uuid);
      assert.equal(log.is_quarantined, false, JSON.stringify(log.quarantine_reasons));
      assert.equal(Number(log.quality_multiplier_q), 1);
      assert.deepEqual(log.quarantine_reasons, []);
      assert.ok(Number(log.form_duration_sec) >= 7000, String(log.form_duration_sec));
    });

    it("a future-dated (+15 min) joint visit caps Q, flags CLOCK_SKEW_FUTURE, and forces EXPIRED_SOLO", async () => {
      const item = await doctorVisit(
        "MR3_TODAY",
        "Dj1",
        doctorForm(1, { formOpenedAt: iso(15 * 60), formSubmittedAt: iso(15 * 60 + 120) }),
      );
      accepted((await h.sync("MR3", [item]))[0]!);
      const log = await logOf(item.client_uuid);
      assert.equal(log.is_joint_visit, true);
      assert.equal(log.asm_verified_status, "EXPIRED_SOLO");
      assert.equal(log.is_quarantined, false, "clock skew soft-caps; it does not hard-quarantine alone");
      assert.ok(Number(log.quality_multiplier_q) <= CLOCK_TAMPER_Q);
      assert.ok(log.quarantine_reasons.includes(QUALITY_REASONS.CLOCK_SKEW_FUTURE), JSON.stringify(log.quarantine_reasons));
      for (const a of await answersOf(log.id)) assert.ok(a.q <= CLOCK_TAMPER_Q);

      const mr3 = await reliabilityOf("MR3");
      assert.ok(mr3);
      assert.equal(mr3.breakdown_json.clockTamperCount, 1);
      assert.ok(mr3.r < 0.7, `clock tamper must lower R, got ${mr3.r}`);
    });

    it("a negative duration stores 0 seconds, flags CLOCK_NEGATIVE_DURATION, and caps Q", async () => {
      const item = await doctorVisit(
        "MR1_TODAY",
        "Sdiv",
        doctorForm(4, { formOpenedAt: iso(-100), formSubmittedAt: iso(-200) }),
      );
      accepted((await h.sync("MR1", [item]))[0]!);
      const log = await logOf(item.client_uuid);
      assert.equal(Number(log.form_duration_sec), 0);
      assert.equal(log.is_quarantined, false, JSON.stringify(log.quarantine_reasons));
      assert.ok(Number(log.quality_multiplier_q) <= CLOCK_TAMPER_Q);
      assert.ok(log.quarantine_reasons.includes(QUALITY_REASONS.CLOCK_NEGATIVE_DURATION), JSON.stringify(log.quarantine_reasons));
      for (const a of await answersOf(log.id)) assert.ok(a.q <= CLOCK_TAMPER_Q);

      const mr1 = await reliabilityOf("MR1");
      assert.ok(mr1);
      assert.ok(mr1.breakdown_json.clockTamperCount >= 1);
    });
  });
});
