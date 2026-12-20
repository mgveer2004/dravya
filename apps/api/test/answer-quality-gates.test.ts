import "./support/quiet.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { getQuestionsForStage, NOT_OBSERVED_OPTION_CODE, QUESTION_BANK_VERSION, type Question } from "@dravya/shared";
import {
  CHEMIST_SPEED_TAP_SECONDS,
  DOCTOR_SPEED_TAP_SECONDS,
  findCloneGroup,
  isClonedAnswerSet,
  QUALITY_REASONS,
  type CloneAnswerSet,
} from "../src/routes/execution-gates.ts";
import { createFieldHarness, iso, visitItem, type Harness, type Json } from "./support/field-harness.ts";

const plainOptions = (q: Question) =>
  q.options.filter((o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp);

const stageAnswers = (stage: number, variant = 0, over: Record<string, Json> = {}): Json[] =>
  getQuestionsForStage(stage).map((q) => {
    const options = plainOptions(q);
    return over[q.code] ?? { questionCode: q.code, optionCode: options[variant % options.length]!.code, sourceTag: "SAW_MYSELF" };
  });

const notObserved = (questionCode: string): Json => ({ questionCode, optionCode: NOT_OBSERVED_OPTION_CODE, sourceTag: "NOT_OBSERVED" });
const allNotObserved = (stage: number): Json[] => getQuestionsForStage(stage).map((q) => notObserved(q.code));

/** A V3_Q4 answer (optional free text on any option) carrying `otherText`. */
const v3q4WithText = (otherText: string): Json => ({ questionCode: "V3_Q4", optionCode: "VERY_CROWDED", sourceTag: "SAW_MYSELF", otherText });

const set = (codes: Record<string, string>, texts: Record<string, string> = {}): CloneAnswerSet =>
  Object.fromEntries(Object.entries(codes).map(([k, optionCode]) => [k, { optionCode, otherText: texts[k] ?? "" }]));

/**
 * AQ-1 (fair clone detection) and AQ-3 (speed-tap floors), over real Express HTTP against PGlite with forced RLS.
 * One scenario per visit stage, so the groups never touch each other.
 */
describe("answer quality gates: AQ-1 clone groups + AQ-3 floors (HTTP + PGlite)", () => {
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
  const submitDoctor = async (key: string, form: Json, payload: Json = {}) => {
    const item = visitItem(await h.targetOf("MR1_TODAY", key), { doctorVisitExecution: form, ...payload });
    accepted((await h.sync("MR1", [item]))[0]!);
    return item.client_uuid as string;
  };
  const logOf = async (clientUuid: string) => {
    const log = (await owner<Json>("SELECT * FROM public.doctor_visit_logs WHERE client_event_id = $1", [clientUuid]))[0];
    assert.ok(log, `missing doctor_visit_log ${clientUuid}`);
    return log;
  };
  const answersOf = (logId: string) =>
    owner<Json>("SELECT is_quarantined, quality_multiplier_q::float8 AS q FROM public.doctor_visit_answers WHERE visit_log_id = $1", [logId]);
  const doctorOf = async (key: string) =>
    (await owner<{ stage: number; visits: number }>(
      "SELECT completed_visit_stage AS stage, total_visit_count AS visits FROM public.doctors WHERE id = $1",
      [h.ent[key]],
    ))[0]!;
  /** The doctors are due `stage + 1`, so a form for that stage is in sequence. */
  const seedStage = (keys: readonly string[], stage: number) =>
    owner("UPDATE public.doctors SET completed_visit_stage = $2 WHERE id = ANY($1::uuid[])", [keys.map((key) => h.ent[key]), stage]);
  const snapshotAnswers = async (key: string) =>
    (await owner<{ n: number }>("SELECT effective_answer_count AS n FROM public.doctor_profile_snapshots WHERE doctor_id = $1", [h.ent[key]]))[0]?.n;
  const cloneCount = async () =>
    (await owner<{ n: number }>("SELECT clone_count AS n FROM public.mr_reliability_scores WHERE mr_id = $1", [h.uid("MR1")]))[0]?.n;
  const assertClean = async (clientUuid: string) => {
    const log = await logOf(clientUuid);
    assert.equal(log.is_quarantined, false, JSON.stringify(log.quarantine_reasons));
    assert.ok(!log.quarantine_reasons.includes(QUALITY_REASONS.CLONED_ANSWERS), JSON.stringify(log.quarantine_reasons));
    return log;
  };

  before(async () => {
    h = await createFieldHarness();
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
  });
  after(async () => {
    await h.close();
  });

  describe("pure rules", () => {
    const base = { A: "1", B: "2", C: "3", D: "4", E: "5" };

    it("isClonedAnswerSet: 5/5 observed; NOT_OBSERVED never matches; distinct free text on both sides breaks a match", () => {
      assert.equal(isClonedAnswerSet(set(base), set(base)), true);
      assert.equal(isClonedAnswerSet(set(base), set({ ...base, A: NOT_OBSERVED_OPTION_CODE })), false);
      const blind = { A: NOT_OBSERVED_OPTION_CODE, B: NOT_OBSERVED_OPTION_CODE, C: NOT_OBSERVED_OPTION_CODE, D: NOT_OBSERVED_OPTION_CODE, E: NOT_OBSERVED_OPTION_CODE };
      assert.equal(isClonedAnswerSet(set(blind), set(blind)), false);
      assert.equal(isClonedAnswerSet(set({ A: "1", B: "2", C: "3" }), set({ A: "1", B: "2", C: "3" })), false, "fewer than 4 questions is never compared");

      assert.equal(isClonedAnswerSet(set(base, { D: "Cipla" }), set(base, { D: "Sun Pharma" })), false);
      assert.equal(isClonedAnswerSet(set(base, { D: "Cipla" }), set(base, { D: "  cIPLA " })), true, "case and padding are ignored");
      assert.equal(isClonedAnswerSet(set(base, { D: "Sun  Pharma" }), set(base, { D: "sun pharma" })), true, "repeated spaces collapse");
      assert.equal(isClonedAnswerSet(set(base, { D: "Cipla" }), set(base)), true, "a note on one side only is not a difference");
      assert.equal(isClonedAnswerSet(set(base, { D: "Cipla" }), set(base, { C: "Cipla" })), false, "the same text on another question differs");
    });

    it("findCloneGroup: a pair is never a group; three mutual clones are, in every arrival order", () => {
      const rows = ["x", "y", "z"].map((id) => ({ id, answers: set(base) }));
      assert.deepEqual(findCloneGroup(set(base), rows.slice(0, 1)), []);
      assert.deepEqual(findCloneGroup(set(base), rows.slice(0, 2)), ["x", "y"]);
      assert.deepEqual(findCloneGroup(set(base), rows), ["x", "y", "z"]);
      assert.deepEqual(findCloneGroup(set(base), [...rows.slice(0, 1), { id: "n", answers: set({ ...base, E: "9" }) }]), []);

      // B and C carry different notes, A none: A-B and A-C clone, B-C do not. No order may ever flag anyone.
      const forms = { A: set(base), B: set(base, { D: "cipla" }), C: set(base, { D: "lupin" }) };
      const keys = Object.keys(forms) as Array<keyof typeof forms>;
      for (const last of keys) {
        const earlier = keys.filter((k) => k !== last).map((k) => ({ id: k, answers: forms[k] }));
        assert.deepEqual(findCloneGroup(forms[last], earlier), [], `last = ${last}`);
      }
    });
  });

  describe("AQ-1 over sync", () => {
    it("2 honest 5/5 look-alikes stay clean; the 3rd quarantines all 3; visits and KPI untouched, profiling excluded", async () => {
      await seedStage(["Gon20", "Gon50", "Gwm45"], 1);
      const first = await submitDoctor("Gon20", doctorForm(2, stageAnswers(2, 0)));
      const second = await submitDoctor("Gon50", doctorForm(2, stageAnswers(2, 0)));
      for (const id of [first, second]) {
        const log = await assertClean(id);
        assert.equal(Number(log.quality_multiplier_q), 1);
        assert.deepEqual(log.quarantine_reasons, []);
      }
      assert.equal((await doctorOf("Gon20")).stage, 2);
      assert.equal((await doctorOf("Gon50")).stage, 2);
      assert.equal(await cloneCount(), 0, "a coincidental pair carries no R clone penalty");
      assert.ok(((await snapshotAnswers("Gon20")) ?? 0) > 0, "the pair's answers feed the profile");

      const third = await submitDoctor("Gwm45", doctorForm(2, stageAnswers(2, 0)));
      for (const id of [first, second, third]) {
        const log = await logOf(id);
        assert.equal(log.is_quarantined, true, id);
        assert.equal(Number(log.quality_multiplier_q), 0);
        assert.deepEqual(log.quarantine_reasons, [QUALITY_REASONS.CLONED_ANSWERS]);
        for (const a of await answersOf(log.id)) assert.deepEqual(a, { is_quarantined: true, q: 0 });
      }
      for (const key of ["Gon20", "Gon50", "Gwm45"]) {
        assert.equal(await snapshotAnswers(key), 0, `${key}: quarantined answers never reach the profile`);
        assert.equal((await doctorOf(key)).visits, 1, `${key}: the met visit still counts`);
        const [visit] = await owner<{ status: string; kpi: boolean }>(
          `SELECT t.status::text AS status, v.counts_toward_kpi AS kpi
           FROM public.route_stop_targets AS t JOIN public.visits AS v ON v.route_stop_target_id = t.id
           WHERE t.id = $1`,
          [await h.targetOf("MR1_TODAY", key)],
        );
        assert.deepEqual(visit, { status: "ON_SITE", kpi: true }, key);
      }
      assert.equal(await cloneCount(), 3);
      // 0026: quarantining the first two clean Visit 2 logs rolls their doctors back to Visit 1; the third was born
      // quarantined and never left its seeded Visit 1.
      assert.deepEqual([(await doctorOf("Gon20")).stage, (await doctorOf("Gon50")).stage, (await doctorOf("Gwm45")).stage], [1, 1, 1]);
    });

    it("all-NOT_OBSERVED forms, and 4/5 look-alikes with one NOT_OBSERVED, are never clones", async () => {
      await seedStage(["Gwmns", "Gdnm45", "Gdnmns"], 4);
      await seedStage(["Qz0", "Qz2", "Qz3"], 5);
      const blind = await Promise.all(["Gwmns", "Gdnm45", "Gdnmns"].map((key) => h.targetOf("MR1_TODAY", key)));
      for (const target of blind) {
        accepted((await h.sync("MR1", [visitItem(target, { doctorVisitExecution: doctorForm(5, allNotObserved(5)) })]))[0]!);
      }
      for (const key of ["Gwmns", "Gdnm45", "Gdnmns"]) {
        const [log] = await owner<Json>("SELECT * FROM public.doctor_visit_logs WHERE doctor_id = $1", [h.ent[key]]);
        assert.equal(log!.is_quarantined, false, key);
        assert.equal((await doctorOf(key)).stage, 5, key);
      }

      const nearly = stageAnswers(6, 0, { V6_Q5: notObserved("V6_Q5") });
      for (const key of ["Qz0", "Qz2", "Qz3"]) await assertClean(await submitDoctor(key, doctorForm(6, nearly)));
    });

    it("distinct free text on identical codes is not a clone; the same text in another case or spacing is", async () => {
      await seedStage(["Qz4", "Qz5", "Dzero", "Dzero2", "Sok", "Sdiv"], 2);
      for (const [key, text] of [["Qz4", "Sun Pharma"], ["Qz5", "Mankind"], ["Dzero", "Lupin"]] as const) {
        await assertClean(await submitDoctor(key, doctorForm(3, stageAnswers(3, 0, { V3_Q4: v3q4WithText(text) }))));
      }

      const same: string[] = [];
      for (const [key, text] of [["Dzero2", "Cipla"], ["Sok", "  cipla "], ["Sdiv", "CIPLA"]] as const) {
        same.push(await submitDoctor(key, doctorForm(3, stageAnswers(3, 0, { V3_Q4: v3q4WithText(text) }))));
      }
      for (const id of same) assert.deepEqual((await logOf(id)).quarantine_reasons, [QUALITY_REASONS.CLONED_ANSWERS]);
    });

    it("a log quarantined for another reason (mock GPS) never completes a group", async () => {
      await seedStage(["Sbad", "Yel1", "Lws1"], 3);
      const mocked = await submitDoctor("Sbad", doctorForm(4, stageAnswers(4, 0)), { gpsMocked: true });
      const a = await submitDoctor("Yel1", doctorForm(4, stageAnswers(4, 0)));
      const b = await submitDoctor("Lws1", doctorForm(4, stageAnswers(4, 0)));
      for (const id of [a, b]) await assertClean(id);
      const log = await logOf(mocked);
      assert.equal(log.is_quarantined, true);
      assert.deepEqual(log.quarantine_reasons, [QUALITY_REASONS.MOCK_GPS]);
    });
  });

  describe("AQ-3 floors", () => {
    it(`doctor: exactly ${DOCTOR_SPEED_TAP_SECONDS} s is clean, one second less is a speed tap (Q = 0.3)`, async () => {
      const onFloor = await logOf(
        await submitDoctor("Eod1", doctorForm(1, stageAnswers(1, 0), { formOpenedAt: iso(-100 - DOCTOR_SPEED_TAP_SECONDS), formSubmittedAt: iso(-100) })),
      );
      assert.equal(onFloor.form_duration_sec, DOCTOR_SPEED_TAP_SECONDS);
      assert.deepEqual(onFloor.quarantine_reasons, []);
      assert.equal(Number(onFloor.quality_multiplier_q), 1);

      const under = await logOf(
        await submitDoctor("Eod2", doctorForm(1, stageAnswers(1, 1), { formOpenedAt: iso(-99 - DOCTOR_SPEED_TAP_SECONDS), formSubmittedAt: iso(-100) })),
      );
      assert.equal(under.form_duration_sec, DOCTOR_SPEED_TAP_SECONDS - 1);
      assert.deepEqual(under.quarantine_reasons, [QUALITY_REASONS.SPEED_ENTRY]);
      assert.equal(Number(under.quality_multiplier_q), 0.3);
      assert.equal(under.is_quarantined, false);
    });

    it(`chemist: exactly ${CHEMIST_SPEED_TAP_SECONDS} s is clean, one second less is a speed tap (Q = 0.3)`, async () => {
      const audit = (openedOffset: number): Json => ({
        linkedDoctorRcpa: [],
        topCompetitorBrand: "Calpol",
        competitorIssue: "NONE",
        shelfStocks: [{ productId: h.ids.P1, status: "IN_STOCK", shelfUnits: 12 }],
        dravyaCounterIssue: "NONE",
        formOpenedAt: iso(openedOffset),
        formSubmittedAt: iso(-100),
      });
      const auditOf = async (key: string, openedOffset: number) => {
        const item = visitItem(await h.targetOf("MR1_TODAY", key), { chemistAuditExecution: audit(openedOffset) });
        accepted((await h.sync("MR1", [item]))[0]!);
        return (await owner<Json>("SELECT * FROM public.chemist_visit_audits WHERE client_event_id = $1", [item.client_uuid]))[0]!;
      };

      const onFloor = await auditOf("Chon", -100 - CHEMIST_SPEED_TAP_SECONDS);
      assert.equal(onFloor.form_duration_sec, CHEMIST_SPEED_TAP_SECONDS);
      assert.deepEqual(onFloor.quarantine_reasons, []);
      assert.equal(Number(onFloor.quality_multiplier_q), 1);

      const under = await auditOf("Chdnm", -99 - CHEMIST_SPEED_TAP_SECONDS);
      assert.equal(under.form_duration_sec, CHEMIST_SPEED_TAP_SECONDS - 1);
      assert.deepEqual(under.quarantine_reasons, [QUALITY_REASONS.SPEED_ENTRY]);
      assert.equal(Number(under.quality_multiplier_q), 0.3);
    });
  });
});
