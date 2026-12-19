import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import {
  contradictionRuleOf,
  CROSS_VISIT_CONFLICT_CODES,
  detectDoctorContradictions,
  getQuestionsForStage,
  MrSummaryResponseSchema,
  NOT_OBSERVED_OPTION_CODE,
  QUESTION_BANK_VERSION,
  SOFT_NUDGE_CODES,
  type DoctorContradictionInput,
  type Question,
} from "@dravya/shared";
import { CROSS_VISIT_LOOKBACK_DAYS, ownRecentAnswers } from "../src/routes/execution-gates.ts";
import { createFieldHarness, iso, visitItem, type Harness, type Json } from "./support/field-harness.ts";

const DAY_S = 86_400;
const DAY_MS = DAY_S * 1000;

const plainOptions = (q: Question) =>
  q.options.filter((o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp);

/** The five answers of a stage; `variant` picks a different real option per question, `over` sets single options. */
const stageAnswers = (stage: number, variant: number, over: Record<string, string> = {}): Json[] =>
  getQuestionsForStage(stage).map((q) => {
    const options = plainOptions(q);
    return { questionCode: q.code, optionCode: over[q.code] ?? options[variant % options.length]!.code, sourceTag: "SAW_MYSELF" };
  });

const detect = (over: Partial<DoctorContradictionInput>) =>
  detectDoctorContradictions({
    currentAnswers: {},
    historicalAnswers: {},
    coreBlock: { timeSpent: "THREE_TO_FIVE_MIN", evidenceLadder: 2, hasPobOrSamplesHistory: false },
    hasDoctorWhatsappNumber: true,
    ...over,
  });

describe("answer quality rules: CX severities, CX_CORE_TIME scope, same-MR lookback (pure)", () => {
  it("only CX_4 and CX_7 are CROSS_VISIT_CONFLICT; the other seven codes are SOFT_NUDGE", () => {
    assert.deepEqual([...CROSS_VISIT_CONFLICT_CODES].sort(), ["CX_4", "CX_7"]);
    const soft = [
      ...detect({ currentAnswers: { V4_Q3: "FIVE_PLUS_MIN" }, historicalAnswers: { V2_Q1: "VERY_HIGH_100_PLUS" }, coreBlock: { timeSpent: "UNDER_1_MIN", evidenceLadder: 2, hasPobOrSamplesHistory: false } }),
      ...detect({ currentAnswers: { V5_Q5: "VERY_INTERESTED", V5_Q1: "LOW" }, historicalAnswers: { V1_Q5: "COMPLETELY_DISMISSIVE", V3_Q2: "MOSTLY_GENERICS" } }),
      ...detect({ currentAnswers: { V6_Q1: "NO_SAMPLES_GIVEN" }, historicalAnswers: { V3_Q5: "YES_REGULARLY" } }),
      ...detect({ currentAnswers: { V8_Q1: "WHATSAPP", V8_Q4: "CLEARLY_WARMING_UP", V8_Q5: "TENSE_DIFFICULT" }, hasDoctorWhatsappNumber: false }),
    ];
    assert.deepEqual(soft.map((c) => c.code).sort(), ["CX_1", "CX_2", "CX_3", "CX_5", "CX_6", "CX_8", "CX_CORE_TIME"]);
    assert.ok(soft.every((c) => c.severity === "SOFT_NUDGE"));

    const hard = [
      ...detect({ currentAnswers: { V3_Q3: "SWITCHES_EASILY" }, historicalAnswers: { V2_Q5: "VERY_LOYAL" } }),
      ...detect({ currentAnswers: { V9_Q3: "PROSPECT_NOT_PRESCRIBING" }, historicalAnswers: { V7_Q4: "ALREADY_PRESCRIBING" } }),
    ];
    assert.deepEqual(hard.map((c) => [c.code, c.severity]), [["CX_4", "CROSS_VISIT_CONFLICT"], ["CX_7", "CROSS_VISIT_CONFLICT"]]);
  });

  it("CX_CORE_TIME fires only on the Visit 4 form itself, never from an old Visit 4 answer", () => {
    const underOneMinute = { timeSpent: "UNDER_1_MIN", evidenceLadder: 2, hasPobOrSamplesHistory: false };
    assert.deepEqual(detect({ currentAnswers: { V4_Q3: "FIVE_PLUS_MIN" }, coreBlock: underOneMinute }).map((c) => c.code), ["CX_CORE_TIME"]);
    assert.deepEqual(detect({ currentAnswers: { V5_Q2: "ANY" }, historicalAnswers: { V4_Q3: "FIVE_PLUS_MIN" }, coreBlock: underOneMinute }), []);
    assert.deepEqual(detect({ currentAnswers: {}, historicalAnswers: { V4_Q3: "FIVE_PLUS_MIN" }, coreBlock: underOneMinute }), []);
  });

  it("ownRecentAnswers keeps only the current MR's answers from the last 90 days and never falls back", () => {
    const now = Date.parse("2026-12-17T12:00:00Z");
    const kept = ownRecentAnswers(
      {
        V2_Q5: { optionCode: "VERY_LOYAL", mrId: "mr-a", answeredAtMs: now - CROSS_VISIT_LOOKBACK_DAYS * DAY_MS },
        V7_Q4: { optionCode: "ALREADY_PRESCRIBING", mrId: "mr-a", answeredAtMs: now - (CROSS_VISIT_LOOKBACK_DAYS * DAY_MS + 1) },
        V2_Q1: { optionCode: "VERY_HIGH_100_PLUS", mrId: "mr-b", answeredAtMs: now - DAY_MS },
      },
      { mrId: "mr-a", occurredAtMs: now },
    );
    assert.deepEqual(kept, { V2_Q5: "VERY_LOYAL" });
  });
});

/**
 * Pass B: the server side of the CX and CV-2 fairness rules over real Express HTTP against PGlite with forced RLS.
 * Earlier answers are seeded as the table owner with explicit visit times; the current visit goes through
 * POST /api/sync/batch as MR1. One scenario runs top to bottom, so the R counts build on earlier tests.
 */
describe("answer quality fairness: CX soft nudges, same-MR CX conflicts, trusted CV-2 (HTTP + PGlite)", () => {
  let h: Harness;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const accepted = (r: Json) => assert.equal(r.status, "ACCEPTED", JSON.stringify(r));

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
  /** The MR always gets a plain ACCEPTED: no Q, quarantine or coaching code ever reaches the device. */
  const syncDoctor = async (key: string, form: Json, itemOver: Json = {}) => {
    const item = visitItem(await h.targetOf("MR1_TODAY", key), { doctorVisitExecution: form }, itemOver);
    assert.deepEqual((await h.sync("MR1", [item]))[0], { client_uuid: item.client_uuid, status: "ACCEPTED" });
    return item.client_uuid as string;
  };

  /** One earlier MET log with a single answer, visited `secondsAgo` before now (also its server insert time). */
  const seedAnswer = async (input: {
    doctor: string;
    mr: "MR1" | "MR2";
    questionCode: string;
    optionCode: string;
    secondsAgo: number;
    quarantined?: boolean;
  }) => {
    const at = iso(-input.secondsAgo);
    const stage = Number(input.questionCode.slice(1, 2));
    const quarantined = input.quarantined === true;
    await owner(
      `WITH log AS (
         INSERT INTO public.doctor_visit_logs
           (client_event_id, route_plan_id, doctor_id, mr_id, visit_stage, outcome, time_spent, evidence_ladder, next_step_agreed,
            form_opened_at, form_submitted_at, form_duration_sec, quality_multiplier_q, is_quarantined, quarantine_reasons, created_at)
         VALUES ($1, $2, $3, $4, $5, 'MET', 'THREE_TO_FIVE_MIN', 2, 'FOLLOW_UP_VISIT',
                 $8::timestamptz - interval '2 minutes', $8::timestamptz, 120, $9, $10, $11::jsonb, $8::timestamptz)
         RETURNING id
       )
       INSERT INTO public.doctor_visit_answers
         (visit_log_id, doctor_id, mr_id, visit_stage, question_code, option_code, source_tag, source_weight_s,
          quality_multiplier_q, is_quarantined, created_at)
       SELECT id, $3, $4, $5, $6, $7, 'SAW_MYSELF', 0.9, $9, $10, $8::timestamptz FROM log`,
      [
        randomUUID(), h.route[input.mr === "MR1" ? "MR1_TODAY" : "MR2_TODAY"], h.ent[input.doctor], h.uid(input.mr), stage,
        input.questionCode, input.optionCode, at, quarantined ? 0 : 1, quarantined,
        JSON.stringify(quarantined ? ["MOCK_GPS_DETECTED"] : []),
      ],
    );
  };

  const logOf = async (clientUuid: string) =>
    (await owner<Json>("SELECT * FROM public.doctor_visit_logs WHERE client_event_id = $1", [clientUuid]))[0]!;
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
  const claimOf = async (doctor: string, mr: "MR1" | "MR2" = "MR1") =>
    (
      await owner<Json>(
        `SELECT is_quarantined, quality_multiplier_q::float8 AS q, conflict_codes FROM public.doctor_visit_answers
         WHERE doctor_id = $1 AND mr_id = $2 AND question_code = 'V3_Q5' AND option_code = 'YES_REGULARLY'`,
        [h.ent[doctor], h.uid(mr)],
      )
    )[0]!;
  const reliabilityOf = async () =>
    (await owner<Json>("SELECT contradiction_count, cv2_mismatch_count FROM public.mr_reliability_scores WHERE mr_id = $1", [h.uid("MR1")]))[0]!;
  /** The doctor is due `stage + 1`, so a form for that stage is in sequence (a seeded answer only reaches its own stage). */
  const seedStage = (key: string, stage: number) =>
    owner("UPDATE public.doctors SET completed_visit_stage = $2 WHERE id = $1", [h.ent[key], stage]);

  /**
   * The visit carries no Gate 3 penalty: log Q 1 with no reasons, every answer at Q 1 and not quarantined. The only
   * conflict codes are the zero-penalty SOFT_NUDGE coaching codes in `softCodes` (question -> codes); none by default.
   */
  const assertUnpenalised = async (clientUuid: string, softCodes: Record<string, string[]> = {}) => {
    const log = await logOf(clientUuid);
    assert.equal(log.is_quarantined, false, clientUuid);
    assert.equal(Number(log.quality_multiplier_q), 1, clientUuid);
    assert.deepEqual(log.quarantine_reasons, [], clientUuid);
    const answers = Object.values(await answersOf(clientUuid));
    assert.ok(answers.length > 0 || log.visit_stage === 10);
    for (const a of answers) {
      assert.equal(a.q, 1, a.question_code);
      assert.equal(a.is_quarantined, false, a.question_code);
      assert.deepEqual(a.conflict_codes, softCodes[a.question_code as string] ?? [], a.question_code);
    }
  };

  before(async () => {
    h = await createFieldHarness();
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
  });
  after(async () => {
    await h.close();
  });

  describe("SOFT_NUDGE codes are recorded silently and never cost Q or R on the server", () => {
    it("Visit 4: CX_CORE_TIME on the form itself and CX_1 against the MR's own Visit 2 answer", async () => {
      await seedAnswer({ doctor: "Gon20", mr: "MR1", questionCode: "V2_Q1", optionCode: "VERY_HIGH_100_PLUS", secondsAgo: 10 * DAY_S });
      await seedStage("Gon20", 3);
      const visit = await syncDoctor("Gon20", doctorForm(4, stageAnswers(4, 0, { V4_Q3: "FIVE_PLUS_MIN" }), { timeSpent: "UNDER_1_MIN" }));
      await assertUnpenalised(visit, { V4_Q3: ["CX_1", "CX_CORE_TIME"] });
      assert.equal((await reliabilityOf()).contradiction_count, 0);
    });

    it("Visit 5 / Visit 10 with under one minute are never nagged by an old Visit 4 answer; CX_2 and CX_5 stay soft", async () => {
      await seedAnswer({ doctor: "Gon50", mr: "MR1", questionCode: "V4_Q3", optionCode: "FIVE_PLUS_MIN", secondsAgo: 20 * DAY_S });
      await seedAnswer({ doctor: "Gon50", mr: "MR1", questionCode: "V1_Q5", optionCode: "COMPLETELY_DISMISSIVE", secondsAgo: 40 * DAY_S });
      await seedAnswer({ doctor: "Gon50", mr: "MR1", questionCode: "V3_Q2", optionCode: "MOSTLY_GENERICS", secondsAgo: 30 * DAY_S });
      const visit5 = await syncDoctor(
        "Gon50",
        doctorForm(5, stageAnswers(5, 0, { V5_Q1: "LOW", V5_Q5: "VERY_INTERESTED" }), { timeSpent: "UNDER_1_MIN" }),
      );
      await assertUnpenalised(visit5, { V5_Q1: ["CX_5"], V5_Q5: ["CX_2"] });

      await seedAnswer({ doctor: "Gwm45", mr: "MR1", questionCode: "V4_Q3", optionCode: "FIVE_PLUS_MIN", secondsAgo: 20 * DAY_S });
      await seedStage("Gwm45", 9);
      const visit10 = await syncDoctor("Gwm45", doctorForm(10, [], { timeSpent: "UNDER_1_MIN" }));
      await assertUnpenalised(visit10);
    });

    it("Visit 6 CX_3 and Visit 8 CX_6 + CX_8 (WhatsApp with no number) stay soft; R counts no contradiction", async () => {
      await seedAnswer({ doctor: "Gwmns", mr: "MR1", questionCode: "V3_Q5", optionCode: "YES_REGULARLY", secondsAgo: 15 * DAY_S });
      await seedStage("Gwmns", 5);
      await seedStage("Gdnm45", 7);
      await assertUnpenalised(await syncDoctor("Gwmns", doctorForm(6, stageAnswers(6, 0, { V6_Q1: "NO_SAMPLES_GIVEN" }))), {
        V6_Q1: ["CX_3"],
      });

      const visit8 = await syncDoctor(
        "Gdnm45",
        doctorForm(8, stageAnswers(8, 0, { V8_Q1: "WHATSAPP", V8_Q4: "CLEARLY_WARMING_UP", V8_Q5: "TENSE_DIFFICULT" })),
      );
      await assertUnpenalised(visit8, { V8_Q1: ["CX_8"], V8_Q4: ["CX_6"], V8_Q5: ["CX_6"] });
      assert.equal((await reliabilityOf()).contradiction_count, 0);
    });
  });

  describe("CROSS_VISIT_CONFLICT (CX_4 / CX_7): the same MR, within 90 days, by real visit time", () => {
    it("CX_4: the MR's own Visit 2 answer from 10 days ago halves Q on the current answer and adds to R", async () => {
      await seedAnswer({ doctor: "Gdnmns", mr: "MR1", questionCode: "V2_Q5", optionCode: "VERY_LOYAL", secondsAgo: 10 * DAY_S });
      const visit = await syncDoctor("Gdnmns", doctorForm(3, stageAnswers(3, 0, { V3_Q3: "SWITCHES_EASILY" })));
      const log = await logOf(visit);
      assert.equal(log.is_quarantined, false);
      assert.equal(Number(log.quality_multiplier_q), 1);
      assert.deepEqual(log.quarantine_reasons, [], "a CX code is never a log quarantine reason");
      const answers = await answersOf(visit);
      assert.deepEqual(answers.V3_Q3!.conflict_codes, ["CX_4"]);
      assert.equal(answers.V3_Q3!.q, 0.5);
      for (const code of ["V3_Q1", "V3_Q2", "V3_Q4", "V3_Q5"]) assert.equal(answers[code]!.q, 1, code);
      assert.equal((await reliabilityOf()).contradiction_count, 1);
    });

    it("CX_7: the MR's own Visit 7 answer from 60 days ago flags Visit 9", async () => {
      await seedAnswer({ doctor: "Gfar", mr: "MR1", questionCode: "V7_Q4", optionCode: "ALREADY_PRESCRIBING", secondsAgo: 60 * DAY_S });
      await seedStage("Gfar", 8);
      const visit = await syncDoctor("Gfar", doctorForm(9, stageAnswers(9, 0, { V9_Q3: "PROSPECT_NOT_PRESCRIBING" })));
      const answers = await answersOf(visit);
      assert.deepEqual(answers.V9_Q3!.conflict_codes, ["CX_7"]);
      assert.equal(answers.V9_Q3!.q, 0.5);
      assert.equal((await reliabilityOf()).contradiction_count, 2);
    });

    it("a different MR's earlier answer (handover, reliever) is never held against this MR", async () => {
      await seedAnswer({ doctor: "Qz0", mr: "MR2", questionCode: "V2_Q5", optionCode: "VERY_LOYAL", secondsAgo: 5 * DAY_S });
      await assertUnpenalised(await syncDoctor("Qz0", doctorForm(3, stageAnswers(3, 1, { V3_Q3: "SWITCHES_EASILY" }))));
    });

    it("when another MR answered last, this MR's older answer is not used instead", async () => {
      await seedAnswer({ doctor: "Qz4", mr: "MR1", questionCode: "V2_Q5", optionCode: "VERY_LOYAL", secondsAgo: 20 * DAY_S });
      await seedAnswer({ doctor: "Qz4", mr: "MR2", questionCode: "V2_Q5", optionCode: "SELECTIVE", secondsAgo: 10 * DAY_S });
      await assertUnpenalised(await syncDoctor("Qz4", doctorForm(3, stageAnswers(3, 4, { V3_Q3: "SWITCHES_EASILY" }))));
    });

    it("the MR's own answer older than 90 days is never held against them", async () => {
      await seedAnswer({ doctor: "Qz2", mr: "MR1", questionCode: "V2_Q5", optionCode: "VERY_LOYAL", secondsAgo: 91 * DAY_S });
      await assertUnpenalised(await syncDoctor("Qz2", doctorForm(3, stageAnswers(3, 2, { V3_Q3: "SWITCHES_EASILY" }))));
    });

    it("an offline visit done earlier that syncs after a later visit is not compared with that later visit", async () => {
      // The later visit (5 minutes ago) reached the server first; the offline one happened an hour ago.
      await seedAnswer({ doctor: "Qz3", mr: "MR1", questionCode: "V2_Q5", optionCode: "VERY_LOYAL", secondsAgo: 300 });
      const offline = await syncDoctor(
        "Qz3",
        doctorForm(3, stageAnswers(3, 3, { V3_Q3: "SWITCHES_EASILY" }), { formOpenedAt: iso(-3700), formSubmittedAt: iso(-3600) }),
        { occurred_at: iso(-3600) },
      );
      await assertUnpenalised(offline);
      assert.equal((await reliabilityOf()).contradiction_count, 2, "none of the fair cases added to R");
    });
  });

  describe("EOD coaching notes on GET /api/reports/mr-summary: managers only, SOFT_NUDGE codes only", () => {
    const report = async (who: string, query: string) =>
      MrSummaryResponseSchema.parse(h.ok(await h.call(who, "GET", `/api/reports/mr-summary?${query}`)));
    const mr1Day = () => `mrId=${h.uid("MR1")}&from=${h.today}&to=${h.today}`;

    it("the ASM gets each soft code of MR1's day once per visit with doctor info and the rule's message; CX_4 / CX_7 never leak", async () => {
      const notes = (await report("ASM1", mr1Day())).coaching_notes ?? assert.fail("coaching_notes missing for the ASM");
      const keyOf = Object.fromEntries(Object.entries(h.ent).map(([key, id]) => [id, key]));
      assert.deepEqual(notes.map((n) => `${keyOf[n.doctor_id]}:${n.code}`).sort(), [
        "Gdnm45:CX_6", "Gdnm45:CX_8", "Gon20:CX_1", "Gon20:CX_CORE_TIME", "Gon50:CX_2", "Gon50:CX_5", "Gwmns:CX_3",
      ]);
      assert.ok(notes.every((n) => SOFT_NUDGE_CODES.includes(n.code) && !CROSS_VISIT_CONFLICT_CODES.includes(n.code)));

      const [gon20] = await owner<Json>(
        `SELECT v.id AS visit_id, l.id AS visit_log_id, d.full_name, v.occurred_at
         FROM public.visits AS v
         JOIN public.doctor_visit_logs AS l ON l.route_target_id = v.route_stop_target_id
         JOIN public.doctors AS d ON d.id = l.doctor_id
         WHERE v.route_stop_target_id = $1`,
        [await h.targetOf("MR1_TODAY", "Gon20")],
      );
      assert.deepEqual(notes.find((n) => n.code === "CX_CORE_TIME"), {
        visit_id: gon20!.visit_id,
        visit_log_id: gon20!.visit_log_id,
        doctor_id: h.ent.Gon20,
        doctor_name: gon20!.full_name,
        mr_id: h.uid("MR1"),
        visit_stage: 4,
        code: "CX_CORE_TIME",
        message: contradictionRuleOf("CX_CORE_TIME")!.message,
        occurred_at: new Date(gon20!.occurred_at).toISOString(),
      });
      assert.match(notes.find((n) => n.code === "CX_8")!.message, /WhatsApp/);

      // The penalised codes are on record (Q x 0.5, counted in R) yet stay out of the coaching notes.
      const [hard] = await owner<{ n: number }>(
        "SELECT count(*)::int AS n FROM public.doctor_visit_answers WHERE mr_id = $1 AND conflict_codes ?| $2::text[] AND quality_multiplier_q = 0.5",
        [h.uid("MR1"), CROSS_VISIT_CONFLICT_CODES],
      );
      assert.equal(hard!.n, 2);
      assert.equal((await reliabilityOf()).contradiction_count, 2, "the seven soft notes add nothing to R");

      for (const who of ["RBM1", "SM"]) assert.deepEqual((await report(who, mr1Day())).coaching_notes, notes, who);
      assert.match(notes.find((n) => n.code === "CX_CORE_TIME")!.message, /^MR spent under one minute/, "3rd-person manager wording");
      assert.ok(notes.every((n) => !/\b(you|your)\b/i.test(n.message)), "no 2nd-person wording reaches a manager");
      h.fails(await h.call("ASM2", "GET", `/api/reports/mr-summary?${mr1Day()}`), 404, "MR_NOT_FOUND");
    });

    it("the CEO never receives coaching notes, even for one MR's single day", async () => {
      const ceo = h.ok(await h.call("CEO", "GET", `/api/reports/mr-summary?${mr1Day()}`));
      MrSummaryResponseSchema.parse(ceo);
      assert.equal("coaching_notes" in ceo, false);
    });

    it("an MR never receives coaching notes, not even about their own day; nor does a subtree or multi-day manager view", async () => {
      for (const query of [`from=${h.today}&to=${h.today}`, mr1Day()]) {
        const own = h.ok(await h.call("MR1", "GET", `/api/reports/mr-summary?${query}`));
        MrSummaryResponseSchema.parse(own);
        assert.equal("coaching_notes" in own, false, query);
        assert.equal(JSON.stringify(own).includes("CX_"), false, query);
      }
      const yesterday = new Date(Date.parse(`${h.today}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
      assert.equal("coaching_notes" in (await report("ASM1", `from=${h.today}&to=${h.today}`)), false, "subtree aggregate");
      assert.equal("coaching_notes" in (await report("ASM1", `mrId=${h.uid("MR1")}&from=${yesterday}&to=${h.today}`)), false, "range");
    });
  });

  describe("CV-2: a trusted same-MR audit quarantines only the MR's own claims from the 30 days before it", () => {
    const link = (doctor: string, chemist: string) =>
      owner(
        `INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, distance_meters, status, requested_by, approved_by, approved_at)
         VALUES ($1, $2, 'SECONDARY', 0, 'ACTIVE', $3, $3, now())`,
        [h.ent[doctor], h.ent[chemist], h.uid("ASM1")],
      );
    const emptyShelfAudit = (doctors: readonly string[], over: Json = {}): Json => ({
      linkedDoctorRcpa: doctors.map((key) => ({ doctorId: h.ent[key], writesDravya: "NOT_SEEN" })),
      topCompetitorBrand: "Dolo 650",
      competitorIssue: "NONE",
      shelfStocks: [{ productId: h.ids.P1, status: "NEVER_STOCKED" }],
      dravyaCounterIssue: "NONE",
      formOpenedAt: iso(-1900),
      formSubmittedAt: iso(-1800),
      ...over,
    });

    it("quarantines the in-window claim; skips a later claim, an already quarantined one, another MR's and a 31-day-old one", async () => {
      // Dlinked: a real synced Visit 3 an hour ago (before the audit at -30 min), dated by visits.occurred_at.
      await seedStage("Dlinked", 2);
      await syncDoctor(
        "Dlinked",
        doctorForm(3, stageAnswers(3, 0, { V3_Q5: "YES_REGULARLY" }), { formOpenedAt: iso(-3700), formSubmittedAt: iso(-3600) }),
        { occurred_at: iso(-3600) },
      );
      await seedAnswer({ doctor: "Sdiv", mr: "MR1", questionCode: "V3_Q5", optionCode: "YES_REGULARLY", secondsAgo: 600 });
      await seedAnswer({ doctor: "Sbad", mr: "MR1", questionCode: "V3_Q5", optionCode: "YES_REGULARLY", secondsAgo: 2 * DAY_S, quarantined: true });
      await seedAnswer({ doctor: "Yel1", mr: "MR2", questionCode: "V3_Q5", optionCode: "YES_REGULARLY", secondsAgo: 2 * DAY_S });
      await seedAnswer({ doctor: "Lws1", mr: "MR1", questionCode: "V3_Q5", optionCode: "YES_REGULARLY", secondsAgo: 31 * DAY_S });
      for (const doctor of ["Sdiv", "Sbad", "Yel1", "Lws1"]) await link(doctor, "Clnk");

      const audit = visitItem(
        await h.targetOf("MR1_TODAY", "Clnk"),
        { chemistAuditExecution: emptyShelfAudit(["Dlinked", "Sdiv", "Sbad", "Yel1", "Lws1"]) },
        { occurred_at: iso(-1800) },
      );
      accepted((await h.sync("MR1", [audit]))[0]!);
      const [row] = await owner<Json>("SELECT quality_multiplier_q::float8 AS q FROM public.chemist_visit_audits WHERE client_event_id = $1", [audit.client_uuid]);
      assert.equal(row!.q, 1, "a clean audit");

      assert.deepEqual(await claimOf("Dlinked"), { is_quarantined: true, q: 0, conflict_codes: ["CV_2_CHEMIST_CONTRADICTION"] });
      assert.deepEqual(await claimOf("Sdiv"), { is_quarantined: false, q: 1, conflict_codes: [] }, "made after the audit");
      assert.deepEqual(await claimOf("Sbad"), { is_quarantined: true, q: 0, conflict_codes: [] }, "already quarantined: not stamped twice");
      assert.deepEqual(await claimOf("Yel1", "MR2"), { is_quarantined: false, q: 1, conflict_codes: [] }, "another MR's claim");
      assert.deepEqual(await claimOf("Lws1"), { is_quarantined: false, q: 1, conflict_codes: [] }, "outside the 30-day window");
      assert.equal((await reliabilityOf()).cv2_mismatch_count, 1);
    });

    it("a speed-tapped audit (Q = 0.3) never triggers CV-2", async () => {
      await seedAnswer({ doctor: "Eod1", mr: "MR1", questionCode: "V3_Q5", optionCode: "YES_REGULARLY", secondsAgo: 2 * DAY_S });
      await link("Eod1", "Chon");
      const audit = visitItem(await h.targetOf("MR1_TODAY", "Chon"), {
        chemistAuditExecution: emptyShelfAudit(["Eod1"], { formOpenedAt: iso(-109), formSubmittedAt: iso(-100) }),
      });
      accepted((await h.sync("MR1", [audit]))[0]!);
      const [row] = await owner<Json>(
        "SELECT quality_multiplier_q::float8 AS q, quarantine_reasons FROM public.chemist_visit_audits WHERE client_event_id = $1",
        [audit.client_uuid],
      );
      assert.deepEqual(row, { q: 0.3, quarantine_reasons: ["AQ_3_SPEED_ENTRY"] });
      assert.deepEqual(await claimOf("Eod1"), { is_quarantined: false, q: 1, conflict_codes: [] });
      assert.equal((await reliabilityOf()).cv2_mismatch_count, 1);
    });
  });
});
