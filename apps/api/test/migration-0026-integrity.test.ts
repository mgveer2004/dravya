import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import {
  ChemistVisitRecapsResponseSchema,
  DoctorVisitRecapsResponseSchema,
  getQuestionsForStage,
  NOT_OBSERVED_OPTION_CODE,
  QUESTION_BANK_VERSION,
  routeWeekStart,
  type Question,
} from "@dravya/shared";
import { createFieldHarness, iso, visitItem, type Harness, type Json } from "./support/field-harness.ts";

const plainOptions = (q: Question) =>
  q.options.filter((o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp);

/** The five answers of a stage; `variant` picks a different real option per question. */
const stageAnswers = (stage: number, variant: number): Json[] =>
  getQuestionsForStage(stage).map((q) => {
    const options = plainOptions(q);
    return { questionCode: q.code, optionCode: options[variant % options.length]!.code, sourceTag: "SAW_MYSELF" };
  });

const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** An instant on an IST calendar day, as the UTC ISO string a phone sends. */
const istAt = (date: string, hhmmss: string) => new Date(`${date}T${hhmmss}+05:30`).toISOString();

const MIGRATION_0026 = readFileSync(new URL("../drizzle/0026_mr_integrity_and_indexes.sql", import.meta.url), "utf8");
/** The two one-time repair statements of 0026, exactly as the migration runs them. */
const BACKFILL = MIGRATION_0026.split("--> statement-breakpoint").filter(
  (s) => s.includes("-- One-time repair:") || s.includes("-- An EOD_AUTO_DIVERT stop with a worked"),
);

/**
 * Migration 0026 over real Express HTTP against PGlite with forced RLS:
 *  1. an ad-hoc visit decided REJECTED / INVALIDATED quarantines its forms, rolls the provisional stage back, is
 *     rescored right after the decision and costs no R;
 *  2. a quarantined log rolls the stage back to the stage before it (never to 0), and a clean redo jumps forward
 *     over the clean logs already on record;
 *  3. an MR can read but never flag another MR's answers;
 *  4. the 23:30 IST auto-close keeps worked targets and rolls stops up; the one-time repair fixes old rows;
 *  5. visit recaps drop REJECTED ad-hoc visits and carry the chemist POB.
 */
describe("migration 0026: MR integrity fixes (HTTP + PGlite)", () => {
  let h: Harness;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const accepted = (r: Json, item: Json) => assert.deepEqual(r, { client_uuid: item.client_uuid, status: "ACCEPTED" });
  const syncOne = async (item: Json) => {
    const [result] = await h.sync("MR1", [item]);
    accepted(result!, item);
    return item.client_uuid as string;
  };

  const doctorForm = (stage: number, answers: Json[]): Json => ({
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
  });
  const chemistForm = (over: Json = {}): Json => ({
    linkedDoctorRcpa: [],
    topCompetitorBrand: "Calpol",
    competitorIssue: "NONE",
    shelfStocks: [{ productId: h.ids.P1, status: "IN_STOCK", shelfUnits: 10 }],
    dravyaCounterIssue: "NONE",
    formOpenedAt: iso(-200),
    formSubmittedAt: iso(-100),
    ...over,
  });

  /** A new MR_AD_HOC stop (born UNAPPROVED_DEVIATION) on today's route with one doctor or chemist target. */
  const adHocTarget = async (key: string, kind: "DOCTOR" | "CHEMIST" = "DOCTOR") => {
    const [stop] = await owner<{ id: string }>(
      `INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, deviation_status, added_by, client_uuid)
       SELECT $1::uuid, coalesce(max(sequence), 0) + 1, 'MR_AD_HOC', 'UNAPPROVED_DEVIATION', $2::uuid, $3::uuid
       FROM public.route_plan_stops WHERE route_plan_id = $1::uuid
       RETURNING id`,
      [h.route.MR1_TODAY, h.uid("MR1"), randomUUID()],
    );
    const [target] = await owner<{ id: string }>(
      "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, chemist_id) VALUES ($1, $2::public.target_type, $3, $4) RETURNING id",
      [stop!.id, kind, kind === "DOCTOR" ? h.ent[key] : null, kind === "CHEMIST" ? h.ent[key] : null],
    );
    return target!.id;
  };

  const seedStage = (key: string, stage: number) => owner("UPDATE public.doctors SET completed_visit_stage = $2 WHERE id = $1", [h.ent[key], stage]);
  const stageOf = async (key: string) =>
    (await owner<{ s: number }>("SELECT completed_visit_stage AS s FROM public.doctors WHERE id = $1", [h.ent[key]]))[0]!.s;
  const logOf = async (clientEventId: string) =>
    (await owner<Json>(
      "SELECT id, is_quarantined, quality_multiplier_q::float8 AS q, quarantine_reasons FROM public.doctor_visit_logs WHERE client_event_id = $1",
      [clientEventId],
    ))[0]!;
  const answersOf = (clientEventId: string) =>
    owner<Json>(
      `SELECT a.is_quarantined, a.quality_multiplier_q::float8 AS q, a.conflict_codes
       FROM public.doctor_visit_answers AS a JOIN public.doctor_visit_logs AS l ON l.id = a.visit_log_id
       WHERE l.client_event_id = $1`,
      [clientEventId],
    );
  const auditOf = async (clientEventId: string) =>
    (await owner<Json>(
      "SELECT is_quarantined, quality_multiplier_q::float8 AS q, quarantine_reasons FROM public.chemist_visit_audits WHERE client_event_id = $1",
      [clientEventId],
    ))[0]!;
  const snapshotAnswers = async (key: string) =>
    (await owner<{ n: number }>("SELECT effective_answer_count AS n FROM public.doctor_profile_snapshots WHERE doctor_id = $1", [h.ent[key]]))[0]?.n;
  const reliability = async () =>
    (await owner<Json>(
      "SELECT reliability_r::float8 AS r, total_visits_evaluated, breakdown_json, computed_at FROM public.mr_reliability_scores WHERE mr_id = $1",
      [h.uid("MR1")],
    ))[0]!;

  /** The ASM's review window closes at 21:30 IST on the route date: late in the evening, decide on a route moved to tomorrow. */
  const decide = async (clientUuid: string, decision: "APPROVED" | "REJECTED") => {
    const [visit] = await owner<{ id: string }>("SELECT id FROM public.visits WHERE client_uuid = $1", [clientUuid]);
    const [clock] = await owner<{ late: boolean }>("SELECT (now() AT TIME ZONE 'Asia/Kolkata')::time >= time '21:15' AS late");
    const moveTo = async (date: string) =>
      owner("UPDATE public.route_plans SET plan_date = $2::date, week_start_date = $3::date WHERE id = $1", [h.route.MR1_TODAY, date, routeWeekStart(date)]);
    if (clock!.late) await moveTo(shiftDate(h.today, 1));
    try {
      return h.ok(await h.call("ASM1", "POST", `/api/visits/${visit!.id}/ad-hoc-decision`, { decision }));
    } finally {
      if (clock!.late) await moveTo(h.today);
    }
  };

  /** A visit log written straight into the table (as the owner, like a past sync); its INSERT trigger runs as usual. */
  const insertLog = async (key: string, stage: number, opts: { joint?: boolean; mr?: string } = {}) => {
    const clientEventId = randomUUID();
    await owner(
      `INSERT INTO public.doctor_visit_logs
         (client_event_id, route_plan_id, doctor_id, mr_id, visit_stage, outcome, time_spent, evidence_ladder, next_step_agreed,
          is_joint_visit, form_opened_at, form_submitted_at, form_duration_sec)
       VALUES ($1, $2, $3, $4, $5, 'MET', 'THREE_TO_FIVE_MIN', 2, 'FOLLOW_UP_VISIT', $6, now() - interval '3 minutes', now(), 180)`,
      [clientEventId, h.route.MR1_TODAY, h.ent[key], h.uid(opts.mr ?? "MR1"), stage, opts.joint ?? false],
    );
    return clientEventId;
  };
  /** The joint ASM disputes a PENDING_ASM log (0020's BEFORE trigger quarantines it in the same row write). */
  const dispute = (clientEventId: string) =>
    owner(
      `UPDATE public.doctor_visit_logs
       SET asm_verified_status = 'ASM_DISPUTED', asm_verified_by = $2, asm_verified_at = now(), asm_dispute_reason_code = 'DOCTOR_NOT_MET'
       WHERE client_event_id = $1`,
      [clientEventId, h.uid("ASM1")],
    );

  before(async () => {
    h = await createFieldHarness();
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
  });
  after(async () => {
    await h.close();
  });

  describe("ad-hoc REJECTED / INVALIDATED quarantine the forms and roll the provisional stage back", () => {
    it("REJECTED: doctor log, answers and chemist audit quarantined; stage 2 -> 1; rescored at once; R untouched", async () => {
      await seedStage("Qz3", 1);
      const doctorVisit = await syncOne(visitItem(await adHocTarget("Qz3"), { doctorVisitExecution: doctorForm(2, stageAnswers(2, 0)) }));
      const chemistVisit = await syncOne(visitItem(await adHocTarget("Chdnm", "CHEMIST"), { chemistAuditExecution: chemistForm() }));
      assert.equal(await stageOf("Qz3"), 2, "an undecided ad-hoc Visit 2 advances the stage provisionally");
      assert.deepEqual(await logOf(doctorVisit).then((l) => [l.is_quarantined, l.quarantine_reasons]), [false, []]);
      assert.ok(((await snapshotAnswers("Qz3")) ?? 0) > 0, "the undecided visit's answers feed the profile");
      const before = await reliability();

      await decide(doctorVisit, "REJECTED");
      await decide(chemistVisit, "REJECTED");

      const log = await logOf(doctorVisit);
      assert.deepEqual([log.is_quarantined, log.q, log.quarantine_reasons], [true, 0, ["AD_HOC_REJECTED"]]);
      const answers = await answersOf(doctorVisit);
      assert.equal(answers.length, 5);
      for (const a of answers) assert.deepEqual(a, { is_quarantined: true, q: 0, conflict_codes: ["AD_HOC_REJECTED"] });
      const audit = await auditOf(chemistVisit);
      assert.deepEqual([audit.is_quarantined, audit.q, audit.quarantine_reasons], [true, 0, ["AD_HOC_REJECTED"]]);
      assert.equal(await stageOf("Qz3"), 1, "the provisional Visit 2 is rolled back");

      assert.equal(await snapshotAnswers("Qz3"), 0, "decideAdHoc rescored the doctor after COMMIT");
      const afterDecision = await reliability();
      assert.ok(new Date(afterDecision.computed_at) > new Date(before.computed_at), "decideAdHoc rescored the MR after COMMIT");
      assert.equal(afterDecision.r, before.r, "an ASM rejection is not a data-integrity penalty");
      assert.equal(afterDecision.total_visits_evaluated, before.total_visits_evaluated);
      assert.deepEqual(afterDecision.breakdown_json.penalties, before.breakdown_json.penalties);
    });

    it("APPROVED is a stage no-op; the 21:30 IST cron INVALIDATED quarantines and rolls back the same way", async () => {
      await seedStage("Qz5", 1);
      await seedStage("Qz4", 1);
      const approved = await syncOne(visitItem(await adHocTarget("Qz5"), { doctorVisitExecution: doctorForm(2, stageAnswers(2, 1)) }));
      const stale = await syncOne(visitItem(await adHocTarget("Qz4"), { doctorVisitExecution: doctorForm(2, stageAnswers(2, 2)) }));

      await decide(approved, "APPROVED");
      assert.deepEqual(await logOf(approved).then((l) => [l.is_quarantined, l.quarantine_reasons]), [false, []]);
      assert.equal(await stageOf("Qz5"), 2);
      assert.ok(((await snapshotAnswers("Qz5")) ?? 0) > 0);

      const [cron] = await owner<{ n: number }>("SELECT app_private.invalidate_unapproved_adhoc_visits() AS n");
      assert.equal(cron!.n, 1);
      const log = await logOf(stale);
      assert.deepEqual([log.is_quarantined, log.q, log.quarantine_reasons], [true, 0, ["AD_HOC_INVALIDATED"]]);
      for (const a of await answersOf(stale)) assert.deepEqual(a, { is_quarantined: true, q: 0, conflict_codes: ["AD_HOC_INVALIDATED"] });
      assert.equal(await stageOf("Qz4"), 1);
      assert.equal(await stageOf("Qz5"), 2, "the approved visit is untouched");
    });
  });

  describe("anchored stage rollback and contiguous advance", () => {
    it("ASM disputes Visit 2 of a doctor at 3: stage 1; a clean redo of Visit 2 jumps straight back to 3", async () => {
      await insertLog("Gfar", 1);
      const disputed = await insertLog("Gfar", 2, { joint: true });
      await insertLog("Gfar", 3);
      assert.equal(await stageOf("Gfar"), 3);

      await dispute(disputed);
      const log = await logOf(disputed);
      assert.deepEqual([log.is_quarantined, log.quarantine_reasons], [true, ["ASM_DISPUTED"]]);
      assert.equal(await stageOf("Gfar"), 1, "rolled back to the stage before the disputed one, not left at 3");

      const redo = await syncOne(visitItem(await h.targetOf("MR1_TODAY", "Gfar"), { doctorVisitExecution: doctorForm(2, stageAnswers(2, 3)) }));
      assert.deepEqual(await logOf(redo).then((l) => [l.is_quarantined, l.quarantine_reasons]), [false, []]);
      assert.equal(await stageOf("Gfar"), 3, "the clean Visit 3 on record carries the stage forward");
    });

    it("a doctor seeded at 5 with no earlier logs whose Visit 6 is disputed goes back to 5, never 0", async () => {
      await seedStage("Sdiv", 5);
      const visit6 = await insertLog("Sdiv", 6, { joint: true });
      assert.equal(await stageOf("Sdiv"), 6);
      await dispute(visit6);
      assert.equal(await stageOf("Sdiv"), 5);
    });

    it("another clean MET log of the same stage keeps the stage when one of them is quarantined", async () => {
      await insertLog("Eod1", 1);
      const second = await insertLog("Eod1", 1, { joint: true });
      assert.equal(await stageOf("Eod1"), 1);
      await dispute(second);
      assert.equal(await stageOf("Eod1"), 1);
    });
  });

  describe("doctor_visit_answers_mr_flag: an MR flags only their own answers", () => {
    it("MR1 reads MR2's answers on an MR1-territory doctor but cannot flag them; MR1's own answers still can be", async () => {
      const answerOf = async (mr: string) => {
        const clientEventId = await insertLog("Yel1", 1, { mr });
        const [row] = await owner<{ id: string }>(
          `INSERT INTO public.doctor_visit_answers
             (visit_log_id, doctor_id, mr_id, visit_stage, question_code, option_code, source_tag, source_weight_s)
           SELECT id, doctor_id, mr_id, 1, 'V1_Q1', 'X', 'SAW_MYSELF', 1 FROM public.doctor_visit_logs WHERE client_event_id = $1
           RETURNING id`,
          [clientEventId],
        );
        return row!.id;
      };
      const theirs = await answerOf("MR2");
      const mine = await answerOf("MR1");

      const seen = await h.as("MR1", (c) => c.query("SELECT id FROM public.doctor_visit_answers WHERE id = ANY($1::uuid[])", [[theirs, mine]]));
      assert.equal(seen.rows.length, 2, "both remain readable as contradiction history");

      const flag = async (id: string) =>
        (await h.as("MR1", (c) => c.query("UPDATE public.doctor_visit_answers SET is_quarantined = true WHERE id = $1", [id]))).rowCount;
      assert.equal(await flag(theirs), 0, "RLS hides another MR's answer from UPDATE");
      assert.equal(await flag(mine), 1);
      const flagged = await owner<{ id: string; is_quarantined: boolean }>(
        "SELECT id, is_quarantined FROM public.doctor_visit_answers WHERE id = ANY($1::uuid[]) ORDER BY id = $2",
        [[theirs, mine], mine],
      );
      assert.deepEqual(flagged.map((r) => r.is_quarantined), [false, true]);
    });
  });

  describe("23:30 IST auto-close and the one-time repair", () => {
    it("keeps a worked ON_SITE doctor, diverts only the PLANNED chemist, and rolls the stop up to COMPLETED", async () => {
      const yesterday = shiftDate(h.today, -1);
      const [plan] = await owner<{ id: string }>(
        `INSERT INTO public.route_plans
           (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, is_joint_visit_day, route_started_at)
         VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(), false, $5::timestamptz)
         RETURNING id`,
        [h.uid("MR1"), h.uid("ASM1"), yesterday, routeWeekStart(yesterday), istAt(yesterday, "09:00:00")],
      );
      const [stop] = await owner<{ id: string }>(
        "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by) VALUES ($1, 1, 'ASM_PLANNED', $2) RETURNING id",
        [plan!.id, h.uid("ASM1")],
      );
      const [doctor] = await owner<{ id: string }>(
        "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id) VALUES ($1, 'DOCTOR', $2) RETURNING id",
        [stop!.id, h.ent.Eod2],
      );
      const [chemist] = await owner<{ id: string }>(
        "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, chemist_id) VALUES ($1, 'CHEMIST', $2) RETURNING id",
        [stop!.id, h.ent.Chon],
      );
      await syncOne(visitItem(doctor!.id, { arrived_at: istAt(yesterday, "09:55:00") }, { occurred_at: istAt(yesterday, "10:00:00") }));

      const close = async () =>
        (await owner<{ n: number }>("SELECT app_private.auto_close_eod_routes($1::timestamptz) AS n", [`${h.today}T00:00:01+05:30`]))[0]!.n;
      assert.equal(await close(), 1);
      const rows = await owner<{ id: string; status: string; stop_status: string; completed_at: Date | null }>(
        `SELECT t.id, t.status::text AS status, s.status::text AS stop_status, s.completed_at
         FROM public.route_stop_targets AS t JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
         WHERE s.id = $1`,
        [stop!.id],
      );
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      assert.equal(byId[doctor!.id]!.status, "ON_SITE");
      assert.equal(byId[chemist!.id]!.status, "EOD_AUTO_DIVERT");
      assert.equal(byId[doctor!.id]!.stop_status, "COMPLETED");
      assert.equal(byId[doctor!.id]!.completed_at?.toISOString(), istAt(yesterday, "10:00:00"), "completed when the doctor was worked");
      assert.equal(await close(), 0, "a second sweep is a no-op");
    });

    it("the repair restores worked / MR-diverted targets the old job overwrote, re-rolls their stops, and is idempotent", async () => {
      assert.equal(BACKFILL.length, 2);
      const date = shiftDate(h.today, -3);
      const at = istAt(date, "11:00:00");
      const [plan] = await owner<{ id: string }>(
        `INSERT INTO public.route_plans
           (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, route_started_at, route_ended_at)
         VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(), $5::timestamptz, $5::timestamptz + interval '14 hours')
         RETURNING id`,
        [h.uid("MR4"), h.uid("ASM1"), date, routeWeekStart(date), istAt(date, "09:00:00")],
      );
      /** One stop the old 0022 closed: every target EOD_AUTO_DIVERT, the stop too. */
      const oldStop = async (sequence: number, targets: Array<{ key: string; kind: "DOCTOR" | "CHEMIST"; visit?: Json }>) => {
        const [stop] = await owner<{ id: string }>(
          "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by, status) VALUES ($1, $2, 'ASM_PLANNED', $3, 'EOD_AUTO_DIVERT') RETURNING id",
          [plan!.id, sequence, h.uid("ASM1")],
        );
        const ids: string[] = [];
        for (const t of targets) {
          const [target] = await owner<{ id: string }>(
            `INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, chemist_id, status, finished_at)
             VALUES ($1, $2::public.target_type, $3, $4, 'EOD_AUTO_DIVERT', $5::timestamptz) RETURNING id`,
            [stop!.id, t.kind, t.kind === "DOCTOR" ? h.ent[t.key] : null, t.kind === "CHEMIST" ? h.ent[t.key] : null, at],
          );
          if (t.visit) {
            await owner(
              `INSERT INTO public.visits (client_uuid, mr_user_id, route_plan_id, route_plan_stop_id, route_stop_target_id, target_type, doctor_id,
                                          chemist_id, status, met, divert_reason, occurred_at, sniper_latitude, sniper_longitude, sniper_accuracy_meters)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::public.target_type, $6, $7, $8::public.visit_status, $9, $10, $11::timestamptz,
                       12.9716, 77.5946, 8)`,
              [h.uid("MR4"), plan!.id, stop!.id, target!.id, t.kind, t.kind === "DOCTOR" ? h.ent[t.key] : null,
                t.kind === "CHEMIST" ? h.ent[t.key] : null, t.visit.status, t.visit.met ?? null, t.visit.divert_reason ?? null, at],
            );
          }
          ids.push(target!.id);
        }
        return { stop: stop!.id, targets: ids };
      };
      const worked = await oldStop(1, [{ key: "Lws1", kind: "DOCTOR", visit: { status: "ON_SITE", met: true } }, { key: "Chon", kind: "CHEMIST" }]);
      const diverted = await oldStop(2, [{ key: "Yel1", kind: "DOCTOR", visit: { status: "MR_DIVERTED", divert_reason: "Clinic shut" } }]);
      const ended = await oldStop(3, [{ key: "Sbad", kind: "DOCTOR", visit: { status: "EOD_AUTO_DIVERT" } }]);

      const runBackfill = async () => {
        let changed = 0;
        for (const statement of BACKFILL) changed += (await h.database.pg.query(statement)).affectedRows ?? 0;
        return changed;
      };
      assert.equal(await runBackfill(), 4, "2 targets restored, then their 2 stops re-rolled");
      const state = async (stopId: string) =>
        owner<Json>(
          `SELECT s.status::text AS stop_status, s.completed_at, s.divert_reason, t.status::text AS status, t.finished_at
           FROM public.route_plan_stops AS s JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
           WHERE s.id = $1 ORDER BY t.target_type`,
          [stopId],
        );
      const stamp = new Date(at);
      assert.deepEqual(await state(worked.stop), [
        { stop_status: "COMPLETED", completed_at: stamp, divert_reason: null, status: "ON_SITE", finished_at: stamp },
        { stop_status: "COMPLETED", completed_at: stamp, divert_reason: null, status: "EOD_AUTO_DIVERT", finished_at: stamp },
      ]);
      assert.deepEqual(await state(diverted.stop), [
        { stop_status: "MR_DIVERTED", completed_at: null, divert_reason: "Clinic shut", status: "MR_DIVERTED", finished_at: stamp },
      ]);
      assert.deepEqual(await state(ended.stop), [
        { stop_status: "EOD_AUTO_DIVERT", completed_at: null, divert_reason: null, status: "EOD_AUTO_DIVERT", finished_at: stamp },
      ], "an End Route visit row keeps its target closed");
      assert.equal(await runBackfill(), 0, "a second run changes nothing");
    });
  });

  describe("visit recaps: REJECTED ad-hoc visits excluded, chemist POB returned", () => {
    it("a REJECTED ad-hoc visit with no form leaves both recaps; the chemist recap prints the audit's POB", async () => {
      const doctorRecaps = async () => DoctorVisitRecapsResponseSchema.parse(h.ok(await h.call("MR1", "GET", `/api/doctors/${h.ent.Adok}/visit-recaps`)));
      const chemistRecaps = async (key: string) =>
        ChemistVisitRecapsResponseSchema.parse(h.ok(await h.call("MR1", "GET", `/api/chemists/${h.ent[key]}/visit-recaps`)));

      const doctorVisit = await syncOne(visitItem(await adHocTarget("Adok")));
      const chemistVisit = await syncOne(visitItem(await adHocTarget("Adrej", "CHEMIST")));
      assert.equal((await doctorRecaps()).total_returned, 1, "an undecided ad-hoc visit is still history");
      assert.equal((await chemistRecaps("Adrej")).total_returned, 1);

      await decide(doctorVisit, "REJECTED");
      await decide(chemistVisit, "REJECTED");
      assert.equal((await doctorRecaps()).total_returned, 0);
      assert.equal((await chemistRecaps("Adrej")).total_returned, 0);

      await syncOne(visitItem(await h.targetOf("MR1_TODAY", "Chon"), { chemistAuditExecution: chemistForm({ pobAmountInr: 2500 }) }));
      const chon = await chemistRecaps("Chon");
      assert.equal(chon.total_returned, 1);
      assert.match(chon.recaps[0]!.audit_summary, /POB recorded: ₹2,500\.$/);
      const [raw] = await h.as("MR1", (c) =>
        c.query<{ pob_amount_inr: number }>("SELECT pob_amount_inr FROM app.get_chemist_visit_recaps($1, 8)", [h.ent.Chon]),
      ).then((r) => r.rows);
      assert.equal(raw!.pob_amount_inr, 2500);
    });
  });
});
