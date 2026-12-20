import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { getQuestionsForStage, NOT_OBSERVED_OPTION_CODE, QUESTION_BANK_VERSION, routeWeekStart, type Question } from "@dravya/shared";
import { QUALITY_REASONS } from "../src/routes/execution-gates.ts";
import { VISIT9_DISPUTE_CAP } from "../src/routes/visit-stage.ts";
import { createFieldHarness, iso, visitItem, type Harness, type Json } from "./support/field-harness.ts";

const DAY_S = 86_400;

const plainOptions = (q: Question) =>
  q.options.filter((o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp);

/** The five answers of a stage; `variant` picks a different real option per question, `over` sets single options. */
const stageAnswers = (stage: number, variant: number, over: Record<string, string> = {}): Json[] =>
  getQuestionsForStage(stage).map((q) => {
    const options = plainOptions(q);
    return { questionCode: q.code, optionCode: over[q.code] ?? options[variant % options.length]!.code, sourceTag: "SAW_MYSELF" };
  });

/** An instant on an IST calendar day, as the UTC ISO string a phone sends. */
const istAt = (date: string, hhmmss: string) => new Date(`${date}T${hhmmss}+05:30`).toISOString();

/**
 * Step 4.7, over real Express HTTP against PGlite with forced RLS and no new migration:
 *  1. a met form that skips a stage (or reaches Visit 10 before the handover) is ACCEPTED but quarantined as
 *     STAGE_OUT_OF_SEQUENCE, and a batch runs its visits in device time order;
 *  2. after VISIT9_DISPUTE_CAP disputed Visit 9 logs the morning bundle reports stage 9 and Visit 10 is in sequence,
 *     while doctors.completed_visit_stage stays 8;
 *  3. quarantined logs and REJECTED / INVALIDATED ad-hoc visits are never contradiction history (0026 also
 *     quarantines those visits' forms and rolls the doctor's provisional stage back).
 */
describe("visit stage sequence, Visit 9 dispute cap and clean contradiction history (HTTP + PGlite)", () => {
  let h: Harness;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  /** The MR always gets a plain ACCEPTED: no quarantine reason ever reaches the device. */
  const acceptedPlain = (r: Json, item: Json) => assert.deepEqual(r, { client_uuid: item.client_uuid, status: "ACCEPTED" });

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
  const doctorItem = (targetId: string, form: Json, payload: Json = {}, itemOver: Json = {}) =>
    visitItem(targetId, { doctorVisitExecution: form, ...payload }, itemOver);
  const syncOne = async (item: Json) => {
    const [result] = await h.sync("MR1", [item]);
    acceptedPlain(result!, item);
    return item.client_uuid as string;
  };
  const planned = (key: string) => h.targetOf("MR1_TODAY", key);

  /** One more stop on a route for a doctor already planned there; `adHoc` makes it an MR_AD_HOC stop. */
  const extraTarget = async (key: string, opts: { routeId?: string; adHoc?: boolean } = {}) => {
    const adHoc = opts.adHoc === true;
    const [stop] = await owner<{ id: string }>(
      `INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, deviation_status, added_by, client_uuid)
       SELECT $1::uuid, coalesce(max(sequence), 0) + 1, $2::public.stop_origin,
              CASE WHEN $3::boolean THEN 'UNAPPROVED_DEVIATION'::public.deviation_status END, $4::uuid, $5::uuid
       FROM public.route_plan_stops WHERE route_plan_id = $1::uuid
       RETURNING id`,
      [opts.routeId ?? h.route.MR1_TODAY, adHoc ? "MR_AD_HOC" : "ASM_PLANNED", adHoc, h.uid(adHoc ? "MR1" : "ASM1"), adHoc ? randomUUID() : null],
    );
    const [target] = await owner<{ id: string }>(
      "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id) VALUES ($1, 'DOCTOR', $2) RETURNING id",
      [stop!.id, h.ent[key]],
    );
    return target!.id;
  };

  /** The doctor is due `stage + 1`. */
  const seedStage = (key: string, stage: number) =>
    owner("UPDATE public.doctors SET completed_visit_stage = $2 WHERE id = $1", [h.ent[key], stage]);
  const stageOf = async (key: string) =>
    (await owner<{ s: number }>("SELECT completed_visit_stage AS s FROM public.doctors WHERE id = $1", [h.ent[key]]))[0]!.s;
  const logOf = async (clientUuid: string) => {
    const log = (await owner<Json>("SELECT * FROM public.doctor_visit_logs WHERE client_event_id = $1", [clientUuid]))[0];
    assert.ok(log, `missing doctor_visit_log ${clientUuid}`);
    return log;
  };
  const answersOf = async (clientUuid: string) =>
    Object.fromEntries(
      (
        await owner<Json>(
          `SELECT a.question_code, a.quality_multiplier_q::float8 AS q, a.conflict_codes, a.is_quarantined
           FROM public.doctor_visit_answers AS a JOIN public.doctor_visit_logs AS l ON l.id = a.visit_log_id
           WHERE l.client_event_id = $1`,
          [clientUuid],
        )
      ).map((a) => [a.question_code as string, a]),
    );
  const assertClean = async (clientUuid: string, reasons: string[] = []) => {
    const log = await logOf(clientUuid);
    assert.equal(log.is_quarantined, false, JSON.stringify(log.quarantine_reasons));
    assert.equal(Number(log.quality_multiplier_q), 1);
    assert.deepEqual(log.quarantine_reasons, reasons);
    return log;
  };
  const assertOutOfSequence = async (clientUuid: string) => {
    const log = await logOf(clientUuid);
    assert.equal(log.is_quarantined, true);
    assert.equal(Number(log.quality_multiplier_q), 0);
    assert.deepEqual(log.quarantine_reasons, [QUALITY_REASONS.STAGE_OUT_OF_SEQUENCE]);
    for (const a of Object.values(await answersOf(clientUuid))) assert.deepEqual([a.is_quarantined, a.q], [true, 0], a.question_code);
    return log;
  };
  const bundleStageOf = async (key: string) =>
    ((h.ok(await h.call("MR1", "GET", "/api/morning-bundle")).doctors as Record<string, Json>)[h.ent[key]!]!).completedVisitStage as number;

  before(async () => {
    h = await createFieldHarness();
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
  });
  after(async () => {
    await h.close();
  });

  describe("stage sequence guard (STAGE_OUT_OF_SEQUENCE)", () => {
    let skipped: Json;

    it("the next stage (completed + 1) is clean and advances completed_visit_stage", async () => {
      await seedStage("Gon20", 2);
      const id = await syncOne(doctorItem(await planned("Gon20"), doctorForm(3, stageAnswers(3, 0))));
      await assertClean(id);
      assert.equal(await stageOf("Gon20"), 3);
    });

    it("a skipped stage is accepted (visit, target and KPI kept) but quarantined; the stage does not move", async () => {
      await seedStage("Gon50", 2);
      const before = (await owner<{ n: number }>("SELECT total_visit_count AS n FROM public.doctors WHERE id = $1", [h.ent.Gon50]))[0]!.n;
      const target = await planned("Gon50");
      skipped = doctorItem(target, doctorForm(5, stageAnswers(5, 0)));
      await syncOne(skipped);

      await assertOutOfSequence(skipped.client_uuid);
      assert.equal(await stageOf("Gon50"), 2);
      const [visit] = await owner<Json>(
        `SELECT t.status::text AS status, v.counts_toward_kpi AS kpi, d.total_visit_count AS visits
         FROM public.route_stop_targets AS t
         JOIN public.visits AS v ON v.route_stop_target_id = t.id
         JOIN public.doctors AS d ON d.id = t.doctor_id
         WHERE t.id = $1`,
        [target],
      );
      assert.deepEqual(visit, { status: "ON_SITE", kpi: true, visits: before + 1 });
    });

    it("Visit 10 before the handover (completed < 9) is accepted but quarantined", async () => {
      await seedStage("Gwm45", 7);
      const id = await syncOne(doctorItem(await planned("Gwm45"), doctorForm(10, [])));
      await assertOutOfSequence(id);
      assert.equal(await stageOf("Gwm45"), 7);
    });

    it("repeating the completed stage or an earlier one is a normal visit, and never lowers the stage", async () => {
      await seedStage("Gwmns", 4);
      await seedStage("Gdnm45", 4);
      await assertClean(await syncOne(doctorItem(await planned("Gwmns"), doctorForm(4, stageAnswers(4, 1)))));
      await assertClean(await syncOne(doctorItem(await planned("Gdnm45"), doctorForm(2, stageAnswers(2, 1)))));
      assert.equal(await stageOf("Gwmns"), 4);
      assert.equal(await stageOf("Gdnm45"), 4);
    });

    it("an idempotent replay of a quarantined item is ACCEPTED untouched (one log, same reasons)", async () => {
      await syncOne(skipped);
      const logs = await owner<Json>("SELECT quarantine_reasons FROM public.doctor_visit_logs WHERE doctor_id = $1", [h.ent.Gon50]);
      assert.deepEqual(logs, [{ quarantine_reasons: [QUALITY_REASONS.STAGE_OUT_OF_SEQUENCE] }]);
      assert.equal(await stageOf("Gon50"), 2);
    });
  });

  describe("chronological batch order", () => {
    it("a 2-day offline batch queued newest first runs Visit 3 (day 1) before Visit 4 (day 2); a replay changes nothing", async () => {
      const yesterday = new Date(Date.parse(`${h.today}T00:00:00Z`) - DAY_S * 1000).toISOString().slice(0, 10);
      // The highest possible id: a route-id tie-break alone would run today's (day 2) visit first.
      const [plan] = await owner<{ id: string }>(
        `INSERT INTO public.route_plans
           (id, mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, is_joint_visit_day, route_started_at)
         VALUES ('ffffffff-ffff-4fff-bfff-ffffffffffff', $1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(), false, $5::timestamptz)
         RETURNING id`,
        [h.uid("MR1"), h.uid("ASM1"), yesterday, routeWeekStart(yesterday), istAt(yesterday, "09:00:00")],
      );
      await seedStage("Gdnmns", 2);
      const day1 = doctorItem(
        await extraTarget("Gdnmns", { routeId: plan!.id }),
        doctorForm(3, stageAnswers(3, 1), { formOpenedAt: istAt(yesterday, "10:55:00"), formSubmittedAt: istAt(yesterday, "11:00:00") }),
        {},
        { occurred_at: istAt(yesterday, "11:00:00") },
      );
      const day2 = doctorItem(await planned("Gdnmns"), doctorForm(4, stageAnswers(4, 2)));

      const results = await h.sync("MR1", [day2, day1]);
      acceptedPlain(results[0]!, day2);
      acceptedPlain(results[1]!, day1);
      await assertClean(day1.client_uuid);
      await assertClean(day2.client_uuid);
      assert.equal(await stageOf("Gdnmns"), 4);

      const replay = await h.sync("MR1", [day2, day1]);
      acceptedPlain(replay[0]!, day2);
      acceptedPlain(replay[1]!, day1);
      const [count] = await owner<{ n: number }>("SELECT count(*)::int AS n FROM public.doctor_visit_logs WHERE doctor_id = $1", [h.ent.Gdnmns]);
      assert.equal(count!.n, 2);
      assert.equal(await stageOf("Gdnmns"), 4);
    });
  });

  describe(`Visit 9 dispute cap (${VISIT9_DISPUTE_CAP})`, () => {
    const dispute = (variant: number) =>
      doctorForm(9, stageAnswers(9, variant), {
        visit9Confirmation: { agreesWithProposedProfile: false, disputeReason: "The tier should be different" },
      });

    it("one dispute keeps the doctor due Visit 9: bundle and database both report 8, and Visit 10 is still out of sequence", async () => {
      await seedStage("Qz2", 8);
      await assertClean(await syncOne(doctorItem(await planned("Qz2"), dispute(0))), [QUALITY_REASONS.VISIT_9_DISPUTE]);
      assert.equal(await stageOf("Qz2"), 8);
      assert.equal(await bundleStageOf("Qz2"), 8);

      await assertOutOfSequence(await syncOne(doctorItem(await extraTarget("Qz2"), doctorForm(10, []))));
      assert.equal(await stageOf("Qz2"), 8);
    });

    it("after the second dispute the bundle reports 9 (database stays 8) and Visit 10 is accepted clean", async () => {
      await seedStage("Qz0", 8);
      await syncOne(doctorItem(await planned("Qz0"), dispute(1), {}, { occurred_at: iso(-3000) }));
      assert.equal(await bundleStageOf("Qz0"), 8);

      await syncOne(doctorItem(await extraTarget("Qz0"), dispute(2), {}, { occurred_at: iso(-2000) }));
      assert.equal(await stageOf("Qz0"), 8, "a disputed Visit 9 never advances the stored stage");
      assert.equal(await bundleStageOf("Qz0"), 9, "the phone computes min(10, 9 + 1) = Visit 10");

      await assertClean(await syncOne(doctorItem(await extraTarget("Qz0"), doctorForm(10, []))));
      assert.equal(await stageOf("Qz0"), 8);
      assert.equal(await bundleStageOf("Qz2"), 8, "another doctor with a single dispute is unaffected");
    });
  });

  describe("contradiction history excludes quarantined logs and REJECTED / INVALIDATED ad-hoc visits", () => {
    /** A clean ad-hoc Visit 2 two hours ago answering V2_Q5 VERY_LOYAL, then the ASM-side decision on its visit row. */
    const adHocLoyalVisit = async (key: string, variant: number, decide: "REJECTED" | "INVALIDATED" | null) => {
      await seedStage(key, 1);
      const id = await syncOne(
        doctorItem(
          await extraTarget(key, { adHoc: true }),
          doctorForm(2, stageAnswers(2, variant, { V2_Q5: "VERY_LOYAL" }), { formOpenedAt: iso(-7300), formSubmittedAt: iso(-7200) }),
          {},
          { occurred_at: iso(-7200) },
        ),
      );
      await assertClean(id);
      // Decided as the table owner: the ASM's own window closes at 21:30 IST, which a test run cannot depend on.
      if (decide === "REJECTED") {
        await owner(
          "UPDATE public.visits SET deviation_status = 'REJECTED', approved_by = $2, approved_at = now() WHERE client_uuid = $1",
          [id, h.uid("ASM1")],
        );
      } else if (decide === "INVALIDATED") {
        await owner("UPDATE public.visits SET deviation_status = 'INVALIDATED', invalidated_at = now() WHERE client_uuid = $1", [id]);
      }
      const [visit] = await owner<{ s: string }>("SELECT deviation_status::text AS s FROM public.visits WHERE client_uuid = $1", [id]);
      assert.equal(visit!.s, decide ?? "UNAPPROVED_DEVIATION");
      if (decide !== null) {
        // 0026: the decision quarantines the ad-hoc form and rolls the provisional Visit 2 back. Re-seeding Visit 2
        // keeps the honest Visit 3 below in sequence, so only the history rule is under test.
        const log = await logOf(id);
        assert.deepEqual([log.is_quarantined, log.quarantine_reasons], [true, [decide === "REJECTED" ? "AD_HOC_REJECTED" : "AD_HOC_INVALIDATED"]]);
        assert.equal(await stageOf(key), 1);
        await seedStage(key, 2);
      }
    };

    it("CX_4: a REJECTED or INVALIDATED ad-hoc Visit 2 never halves Q on a later honest Visit 3; an undecided one still does", async () => {
      const cases = [
        { key: "Qz3", variant: 0, decide: "REJECTED", codes: [], q: 1 },
        { key: "Qz4", variant: 1, decide: "INVALIDATED", codes: [], q: 1 },
        { key: "Qz5", variant: 2, decide: null, codes: ["CX_4"], q: 0.5 },
      ] as const;
      for (const c of cases) {
        const plannedTarget = await planned(c.key);
        await adHocLoyalVisit(c.key, c.variant, c.decide);
        const honest = await syncOne(
          doctorItem(plannedTarget, doctorForm(3, stageAnswers(3, c.variant + 2, { V3_Q3: "SWITCHES_EASILY" }))),
        );
        const log = await assertClean(honest);
        assert.equal(log.visit_stage, 3);
        const answer = (await answersOf(honest)).V3_Q3!;
        assert.deepEqual(answer.conflict_codes, c.codes, c.key);
        assert.equal(answer.q, c.q, c.key);
        assert.equal(answer.is_quarantined, false, c.key);
      }
    });

    it("a quarantined log is never history, even when its answer row was left unquarantined", async () => {
      await seedStage("Sok", 2);
      await owner(
        `WITH log AS (
           INSERT INTO public.doctor_visit_logs
             (client_event_id, route_plan_id, doctor_id, mr_id, visit_stage, outcome, time_spent, evidence_ladder, next_step_agreed,
              form_opened_at, form_submitted_at, form_duration_sec, quality_multiplier_q, is_quarantined, quarantine_reasons, created_at)
           VALUES ($1, $2, $3, $4, 2, 'MET', 'THREE_TO_FIVE_MIN', 2, 'FOLLOW_UP_VISIT',
                   now() - interval '10 days 2 minutes', now() - interval '10 days', 120, 0, true, '["MOCK_GPS_DETECTED"]'::jsonb,
                   now() - interval '10 days')
           RETURNING id
         )
         INSERT INTO public.doctor_visit_answers
           (visit_log_id, doctor_id, mr_id, visit_stage, question_code, option_code, source_tag, source_weight_s,
            quality_multiplier_q, is_quarantined, created_at)
         SELECT id, $3, $4, 2, 'V2_Q5', 'VERY_LOYAL', 'SAW_MYSELF', 0.9, 1, false, now() - interval '10 days' FROM log`,
        [randomUUID(), h.route.MR1_TODAY, h.ent.Sok, h.uid("MR1")],
      );
      const honest = await syncOne(doctorItem(await planned("Sok"), doctorForm(3, stageAnswers(3, 5, { V3_Q3: "SWITCHES_EASILY" }))));
      await assertClean(honest);
      assert.deepEqual((await answersOf(honest)).V3_Q3, { question_code: "V3_Q3", q: 1, conflict_codes: [], is_quarantined: false });
    });

    it("samples from a quarantined (mock GPS) visit are not POB / samples history; a clean visit's samples still are", async () => {
      /** An honest V3_Q5 "writes regularly" claim 10 days ago, then a Visit 5 with samples two hours ago. */
      const history = async (key: string, variant: number, gpsMocked: boolean) => {
        const plannedTarget = await planned(key);
        await seedStage(key, 5);
        await owner(
          `WITH log AS (
             INSERT INTO public.doctor_visit_logs
               (client_event_id, route_plan_id, doctor_id, mr_id, visit_stage, outcome, time_spent, evidence_ladder, next_step_agreed,
                form_opened_at, form_submitted_at, form_duration_sec, created_at)
             VALUES ($1, $2, $3, $4, 3, 'MET', 'THREE_TO_FIVE_MIN', 2, 'FOLLOW_UP_VISIT',
                     now() - interval '10 days 2 minutes', now() - interval '10 days', 120, now() - interval '10 days')
             RETURNING id
           )
           INSERT INTO public.doctor_visit_answers
             (visit_log_id, doctor_id, mr_id, visit_stage, question_code, option_code, source_tag, source_weight_s, created_at)
           SELECT id, $3, $4, 3, 'V3_Q5', 'YES_REGULARLY', 'DOCTOR_SAID', 1, now() - interval '10 days' FROM log`,
          [randomUUID(), h.route.MR1_TODAY, h.ent[key], h.uid("MR1")],
        );
        const sampled = await syncOne(
          doctorItem(
            await extraTarget(key),
            doctorForm(5, stageAnswers(5, variant), {
              samplesGiven: [{ productId: h.ids.P1, units: 3 }],
              formOpenedAt: iso(-7300),
              formSubmittedAt: iso(-7200),
            }),
            gpsMocked ? { gpsMocked: true } : {},
            { occurred_at: iso(-7200) },
          ),
        );
        assert.equal((await logOf(sampled)).is_quarantined, gpsMocked);
        return syncOne(doctorItem(plannedTarget, doctorForm(6, stageAnswers(6, variant, { V6_Q1: "NO_SAMPLES_GIVEN" }))));
      };

      const afterMocked = await history("Dzero", 0, true);
      await assertClean(afterMocked);
      assert.deepEqual((await answersOf(afterMocked)).V6_Q1!.conflict_codes, ["CX_3"], "the mocked visit's samples are not on record");

      const afterClean = await history("Dzero2", 1, false);
      await assertClean(afterClean);
      assert.deepEqual((await answersOf(afterClean)).V6_Q1!.conflict_codes, [], "a clean visit's samples are on record");
    });
  });
});
