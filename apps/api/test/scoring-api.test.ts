import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import {
  DoctorProfileResponseSchema,
  JointVisitVerifyResponseSchema,
  MrReliabilityResponseSchema,
  QUESTION_BANK_VERSION,
  RecomputeScoresResponseSchema,
} from "@dravya/shared";
import { jointVisitConfig, parseEnv } from "../src/config/env.ts";
import { bootCheck } from "../src/db/boot-check.ts";
import { createFieldHarness, iso, MG_PIN, northOf, PIN, sniperFix, visitItem, type Harness, type Json } from "./support/field-harness.ts";

const answerOf = (questionCode: string, optionCode: string, sourceTag = "SAW_MYSELF"): Json => ({ questionCode, optionCode, sourceTag });

/** Visit 1 + Visit 2 observations of a guideline-led, academic doctor (EVIDENCE_DRIVEN). */
const V1_EVIDENCE = [
  ["V1_Q1", "CLINICAL_FORMAL"],
  ["V1_Q2", "ACADEMIC_MATERIAL"],
  ["V1_Q3", "MANAGED_ACCESSIBLE"],
  ["V1_Q4", "AUTHORITATIVE_STRICT"],
  ["V1_Q5", "ACTIVELY_ENGAGED"],
] as const;
const V2_EVIDENCE = [
  answerOf("V2_Q1", "MODERATE_20_50"),
  answerOf("V2_Q2", "GENERAL_MIXED"),
  answerOf("V2_Q3", "PREVENTIVE_ROUTINE"),
  answerOf("V2_Q4", "HOSPITAL_PHARMACY"),
  answerOf("V2_Q5", "SELECTIVE"),
];
const V1_ALT = [
  answerOf("V1_Q1", "WARM_CONVERSATIONAL"),
  answerOf("V1_Q2", "COMPETITOR_ITEMS"),
  answerOf("V1_Q3", "EASY_ACCESS"),
  answerOf("V1_Q4", "EMPATHETIC_COMFORTING"),
  answerOf("V1_Q5", "PASSIVE_POLITE"),
];
const V3_REGULAR = [
  answerOf("V3_Q1", "NO_SINGLE_MAIN_BRAND"),
  answerOf("V3_Q2", "MIX_BRANDED_AFFORDABLE"),
  answerOf("V3_Q3", "ROTATES_2_3_BRANDS"),
  answerOf("V3_Q4", "MODERATE_ACTIVITY"),
  answerOf("V3_Q5", "YES_REGULARLY", "DOCTOR_SAID"),
];
const V4_FAST = [
  answerOf("V4_Q1", "PATIENT_AFFORDABILITY"),
  answerOf("V4_Q2", "QUICK_VERBAL_SUMMARY"),
  answerOf("V4_Q3", "ONE_TO_THREE_MIN"),
  answerOf("V4_Q4", "PRACTICAL_PATIENT"),
  answerOf("V4_Q5", "POLITELY_NODS"),
];

/**
 * Step 5A Passes 5A-1 / 5A-2A / 5A-2B: migrations 0019 + 0020, the post-sync scoring hook (w = S x R x Q x D, hysteresis,
 * tier, Dravya stage), MR reliability R, the 3-action Joint Visit verification (30-minute window, RBM integrity
 * alerts, dispute quarantine), the asm_* column lock and the admin recompute, over real Express HTTP against PGlite
 * with forced RLS. One scenario runs top to bottom, so each test builds on the state left by the previous one.
 */
describe("trust-weighted scoring: migrations 0019-0020, sync rescoring, MR reliability, Joint Visit verification (HTTP + PGlite)", () => {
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
  const doctorVisit = async (routeKey: string, key: string, form: Json, payload: Json = {}) =>
    visitItem(await h.targetOf(routeKey, key), { doctorVisitExecution: form, ...payload });

  const snapshotOf = async (key: string) =>
    (await owner<Json>("SELECT * FROM public.doctor_profile_snapshots WHERE doctor_id = $1", [h.ent[key]]))[0];
  const summaryOf = async (key: string) =>
    (await owner<Json>("SELECT primary_profile, doctor_tier, dravya_stage FROM public.doctors WHERE id = $1", [h.ent[key]]))[0];
  const reliabilityOf = async (who: string) =>
    (await owner<Json>("SELECT * FROM public.mr_reliability_scores WHERE mr_id = $1", [h.uid(who)]))[0];
  const logIdOf = async (clientUuid: string) =>
    (await owner<{ id: string }>("SELECT id FROM public.doctor_visit_logs WHERE client_event_id = $1", [clientUuid]))[0]!.id;
  /** The doctor is due `stage + 1`, so a form for that stage is in sequence. */
  const seedStage = (key: string, stage: number) =>
    owner("UPDATE public.doctors SET completed_visit_stage = $2 WHERE id = $1", [h.ent[key], stage]);

  const joint: Record<string, string> = {};

  before(async () => {
    h = await createFieldHarness();
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
    h.ok(await h.call("MR3", "POST", `/api/routes/${h.route.MR3_TODAY}/start`, {}));
  });
  after(async () => {
    await h.close();
  });

  describe("migration 0019", () => {
    it("applies cleanly: boot check, forced RLS on both score tables, read-only for the request path", async () => {
      await bootCheck({ db: h.database.db });
      const rls = await owner<{ relname: string; on: boolean }>(
        `SELECT relname, relrowsecurity AND relforcerowsecurity AS on FROM pg_class
         WHERE relname IN ('mr_reliability_scores', 'doctor_profile_snapshots') AND relkind = 'r'`,
      );
      assert.equal(rls.length, 2);
      for (const row of rls) assert.equal(row.on, true, row.relname);

      await h.dbRejects(
        h.as("MR1", (c) => c.query("INSERT INTO public.doctor_profile_snapshots (doctor_id, confidence) VALUES ($1, 'EMERGING')", [h.ent.Gon20])),
        "42501",
        /permission denied/,
      );
      await h.dbRejects(
        h.as("CEO", (c) => c.query("INSERT INTO public.mr_reliability_scores (mr_id, reliability_r) VALUES ($1, 1)", [h.uid("MR1")])),
        "42501",
        /permission denied/,
      );
      await h.dbRejects(
        h.as("ASM1", (c) => c.query("UPDATE public.doctors SET primary_profile = 'EVIDENCE_DRIVEN' WHERE id = $1", [h.ent.Gon20])),
        "42501",
        /permission denied/,
      );
      const [privs] = await owner<{ private_note: boolean }>(
        "SELECT has_column_privilege('app_admin', 'public.doctor_visit_logs', 'private_note', 'SELECT') AS private_note",
      );
      assert.equal(privs!.private_note, false, "the scoring engine never reads private notes");
    });
  });

  describe("post-sync rescoring", () => {
    it("a Visit 2 sync profiles the doctor EVIDENCE_DRIVEN from Visits 1-2 and mirrors the summary onto doctors", async () => {
      const [seeded] = await owner<{ id: string }>(
        `INSERT INTO public.doctor_visit_logs
           (client_event_id, route_plan_id, doctor_id, mr_id, visit_stage, outcome, time_spent, evidence_ladder, next_step_agreed,
            form_opened_at, form_submitted_at, form_duration_sec, created_at)
         VALUES ($1, $2, $3, $4, 1, 'MET', 'THREE_TO_FIVE_MIN', 2, 'FOLLOW_UP_VISIT',
                 now() - interval '7 days 2 minutes', now() - interval '7 days', 120, now() - interval '7 days')
         RETURNING id`,
        [randomUUID(), h.route.MR1_TODAY, h.ent.Gon20, h.uid("MR1")],
      );
      for (const [questionCode, optionCode] of V1_EVIDENCE) {
        await owner(
          `INSERT INTO public.doctor_visit_answers
             (visit_log_id, doctor_id, mr_id, visit_stage, question_code, option_code, source_tag, source_weight_s, created_at)
           VALUES ($1, $2, $3, 1, $4, $5, 'SAW_MYSELF', 0.9, now() - interval '7 days')`,
          [seeded!.id, h.ent.Gon20, h.uid("MR1"), questionCode, optionCode],
        );
      }
      assert.equal(await snapshotOf("Gon20"), undefined);

      accepted((await h.sync("MR1", [await doctorVisit("MR1_TODAY", "Gon20", doctorForm(2, V2_EVIDENCE))]))[0]!);

      const snapshot = await snapshotOf("Gon20");
      assert.ok(snapshot, "the sync hook wrote a snapshot");
      assert.equal(snapshot.primary_profile, "EVIDENCE_DRIVEN");
      assert.equal(snapshot.secondary_profile, null);
      assert.equal(snapshot.confidence, "EMERGING");
      assert.equal(snapshot.hysteresis_state, "ENTERED");
      assert.equal(snapshot.effective_answer_count, 10);
      assert.equal(snapshot.distinct_stage_count, 2);
      assert.equal(snapshot.tier, "B");
      assert.equal(snapshot.dravya_stage, "AWARE");
      assert.ok(snapshot.profile_scores_json.EVIDENCE_DRIVEN >= 60, JSON.stringify(snapshot.profile_scores_json));
      // 9 informative answers at w = 0.9 x 0.70 x 1 x D (D ~ 0.95 for the week-old Visit 1); GENERAL_MIXED is neutral.
      const weight = Number(snapshot.total_effective_weight);
      assert.ok(weight > 6 && weight < 6.3, String(weight));
      assert.deepEqual(await summaryOf("Gon20"), { primary_profile: "EVIDENCE_DRIVEN", doctor_tier: "B", dravya_stage: "AWARE" });

      const mr1 = await reliabilityOf("MR1");
      assert.equal(Number(mr1!.reliability_r), 0.7);
      assert.equal(mr1!.total_visits_evaluated, 2);
    });

    it("GET /api/doctors/:doctorId/profile returns the snapshot and guides to every role that can see the doctor", async () => {
      const body = DoctorProfileResponseSchema.parse(h.ok(await h.call("MR1", "GET", `/api/doctors/${h.ent.Gon20}/profile`)));
      assert.equal(body.primaryProfile, "EVIDENCE_DRIVEN");
      assert.equal(body.confidence, "EMERGING");
      assert.equal(body.primaryGuide?.profile, "EVIDENCE_DRIVEN");
      assert.ok((body.primaryGuide?.visit10Playbook.length ?? 0) > 0);
      assert.equal(body.secondaryGuide, null);
      assert.equal(body.recentCleanAnswerCount, 10);
      assert.equal(body.thresholds.enter, 60);
      assert.equal(typeof body.computedAt, "string");
      for (const who of ["ASM1", "RBM1", "SM", "CEO"]) {
        assert.equal(h.ok(await h.call(who, "GET", `/api/doctors/${h.ent.Gon20}/profile`)).primaryProfile, "EVIDENCE_DRIVEN", who);
      }

      const empty = DoctorProfileResponseSchema.parse(h.ok(await h.call("MR1", "GET", `/api/doctors/${h.ent.Gon50}/profile`)));
      assert.equal(empty.confidence, "INSUFFICIENT_DATA");
      assert.equal(empty.primaryProfile, null);
      assert.equal(empty.computedAt, null);

      h.fails(await h.call("MR3", "GET", `/api/doctors/${h.ent.Gon20}/profile`), 404, "DOCTOR_NOT_FOUND");
      h.fails(await h.call("MR1", "GET", "/api/doctors/not-a-uuid/profile"), 400, "VALIDATION_ERROR");
      assert.equal((await h.call(null, "GET", `/api/doctors/${h.ent.Gon20}/profile`)).status, 401);
    });

    it("a chemist audit rescoring: RCPA corroboration and verified POB raise R; the doctor becomes an ADVOCATE in tier A", async () => {
      await seedStage("Dlinked", 2);
      accepted((await h.sync("MR1", [await doctorVisit("MR1_TODAY", "Dlinked", doctorForm(3, V3_REGULAR))]))[0]!);
      assert.equal((await snapshotOf("Dlinked"))!.dravya_stage, "ADOPTING");

      const audit = visitItem(await h.targetOf("MR1_TODAY", "Clnk"), {
        chemistAuditExecution: {
          linkedDoctorRcpa: [{ doctorId: h.ent.Dlinked, writesDravya: "REGULARLY" }],
          topCompetitorBrand: "Dolo 650",
          competitorIssue: "NONE",
          shelfStocks: [{ productId: h.ids.P1, status: "IN_STOCK", shelfUnits: 10 }],
          dravyaCounterIssue: "NONE",
          pobAmountInr: 1500,
          pobAttributedDoctorIds: [h.ent.Dlinked],
          formOpenedAt: iso(-200),
          formSubmittedAt: iso(-100),
        },
      });
      accepted((await h.sync("MR1", [audit]))[0]!);

      const mr1 = await reliabilityOf("MR1");
      assert.equal(mr1!.chemist_corroborated_count, 1);
      assert.equal(mr1!.total_visits_evaluated, 4);
      assert.equal(Number(mr1!.reliability_r), 0.75, "0.70 prior + 0.03 corroborated + 0.02 verified POB");
      assert.equal(mr1!.breakdown_json.pobVerifiedCount, 1);

      const snapshot = await snapshotOf("Dlinked");
      assert.equal(snapshot!.dravya_stage, "ADVOCATE");
      assert.equal(snapshot!.tier, "A");
      assert.equal(snapshot!.confidence, "INSUFFICIENT_DATA", "one stage is never enough for a profile");
      assert.equal(snapshot!.primary_profile, null);
      assert.deepEqual(await summaryOf("Dlinked"), { primary_profile: null, doctor_tier: "A", dravya_stage: "ADVOCATE" });
    });

    it("an AQ-3 speed tap lowers R as a rate over the MR's visits", async () => {
      await seedStage("Gwm45", 3);
      const item = await doctorVisit("MR1_TODAY", "Gwm45", doctorForm(4, V4_FAST, { formOpenedAt: iso(-115), formSubmittedAt: iso(-100) }));
      accepted((await h.sync("MR1", [item]))[0]!);
      const mr1 = await reliabilityOf("MR1");
      assert.equal(mr1!.speed_tap_count, 1);
      assert.equal(mr1!.total_visits_evaluated, 5);
      assert.equal(Number(mr1!.reliability_r), 0.71, "0.75 - 0.40 x 1 / (5 + 5)");
      const snapshot = await snapshotOf("Gwm45");
      assert.equal(snapshot!.effective_answer_count, 5, "Q = 0.3 answers still count, at a third of the weight");
    });
  });

  describe("migration 0020", () => {
    it("applies cleanly: rbm_integrity_alerts forced RLS + trigger-written only; app_request reads no asm_* column", async () => {
      const [shape] = await owner<Json>(
        `SELECT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.rbm_integrity_alerts'::regclass) AS forced,
                (SELECT array_agg(attname::text ORDER BY attname) FROM pg_attribute
                 WHERE attrelid = 'public.doctor_visit_logs'::regclass AND attnum > 0 AND NOT attisdropped
                   AND starts_with(attname, 'asm_')) AS asm_columns,
                (SELECT count(*)::int FROM pg_attribute
                 WHERE attrelid = 'public.doctor_visit_logs'::regclass AND attnum > 0 AND NOT attisdropped
                   AND starts_with(attname, 'asm_')
                   AND has_column_privilege('app_request', 'public.doctor_visit_logs', attname, 'SELECT')) AS request_readable_asm,
                (SELECT count(*)::int FROM pg_attribute
                 WHERE attrelid = 'public.doctor_visit_logs'::regclass AND attnum > 0 AND NOT attisdropped
                   AND NOT starts_with(attname, 'asm_')
                   AND NOT has_column_privilege('app_request', 'public.doctor_visit_logs', attname, 'SELECT')) AS request_unreadable_other,
                has_column_privilege('app_admin', 'public.doctor_visit_logs', 'asm_verified_status', 'SELECT') AS engine_reads_status,
                has_table_privilege('app_request', 'public.rbm_integrity_alerts', 'INSERT') AS request_inserts_alerts,
                has_table_privilege('app_admin', 'public.rbm_integrity_alerts', 'INSERT') AS admin_inserts_alerts`,
      );
      assert.deepEqual(shape, {
        forced: true,
        asm_columns: [
          "asm_dispute_note", "asm_dispute_reason_code", "asm_distance_m", "asm_radius_limit_m", "asm_verified_at",
          "asm_verified_by", "asm_verified_status", "asm_within_radius",
        ],
        request_readable_asm: 0,
        request_unreadable_other: 0,
        engine_reads_status: true,
        request_inserts_alerts: false,
        admin_inserts_alerts: false,
      });

      for (const who of ["MR1", "ASM2", "CEO"]) {
        await h.dbRejects(
          h.as(who, (c) => c.query("SELECT asm_verified_status FROM public.doctor_visit_logs LIMIT 1")),
          "42501",
          /permission denied/,
        );
        await h.dbRejects(h.as(who, (c) => c.query("SELECT * FROM public.doctor_visit_logs LIMIT 1")), "42501", /permission denied/);
        await h.as(who, (c) => c.query("SELECT id, outcome, is_joint_visit, quality_multiplier_q FROM public.doctor_visit_logs LIMIT 1"));
      }
      await h.dbRejects(
        h.as("RBM1", (c) =>
          c.query(
            `INSERT INTO public.rbm_integrity_alerts (alert_type, visit_log_id, asm_user_id, mr_user_id, doctor_id, asm_distance_m, radius_limit_m)
             SELECT 'ASM_AWAY_JOINT_CONFIRM', gen_random_uuid(), $1, $1, $2, 1, 1`,
            [h.uid("ASM2"), h.ent.Dj1],
          ),
        ),
        "42501",
        /permission denied/,
      );
    });

    it("the radius and the window are configuration only (JOINT_VISIT_RADIUS_METERS / JOINT_VISIT_WINDOW_MINUTES)", () => {
      const base = { DATABASE_URL: "postgresql://u:p@localhost:6543/db", JWT_SECRET: "s".repeat(64) };
      assert.deepEqual(jointVisitConfig(parseEnv(base)), { radiusMeters: 250, windowMinutes: 30 });
      assert.deepEqual(
        jointVisitConfig(parseEnv({ ...base, JOINT_VISIT_RADIUS_METERS: "300", JOINT_VISIT_WINDOW_MINUTES: "45" })),
        { radiusMeters: 300, windowMinutes: 45 },
      );
      assert.throws(() => parseEnv({ ...base, JOINT_VISIT_RADIUS_METERS: "10" }), /JOINT_VISIT_RADIUS_METERS/);
    });
  });

  describe("Joint Visit ASM verification", () => {
    const path = (id: string) => `/api/asm/joint-visits/${id}/verify`;
    const seedJointLog = async (doctorKey: string, submittedMinutesAgo: number) =>
      (
        await owner<{ id: string }>(
          `INSERT INTO public.doctor_visit_logs
             (client_event_id, route_plan_id, doctor_id, mr_id, visit_stage, outcome, is_joint_visit, time_spent, evidence_ladder,
              next_step_agreed, form_opened_at, form_submitted_at, form_duration_sec)
           VALUES ($1, $2, $3, $4, 1, 'MET', true, 'THREE_TO_FIVE_MIN', 2, 'FOLLOW_UP_VISIT',
                   now() - make_interval(mins => $5::int, secs => 120), now() - make_interval(mins => $5::int), 120)
           RETURNING id`,
          [randomUUID(), h.route.MR3_TODAY, h.ent[doctorKey], h.uid("MR3"), submittedMinutesAgo],
        )
      )[0]!.id;
    const asmStateOf = async (id: string) =>
      (
        await owner<Json>(
          `SELECT asm_verified_status, asm_verified_by, asm_distance_m, asm_within_radius, asm_radius_limit_m,
                  asm_dispute_reason_code, asm_dispute_note, asm_verified_at IS NOT NULL AS stamped,
                  is_quarantined, quality_multiplier_q::float8 AS q, quarantine_reasons
           FROM public.doctor_visit_logs WHERE id = $1`,
          [id],
        )
      )[0]!;

    it("a MET doctor visit on a Joint Visit Day is born PENDING_ASM, or EXPIRED_SOLO when it syncs after 30 min", async () => {
      const dj1 = await doctorVisit("MR3_TODAY", "Dj1", doctorForm(1, V1_ALT));
      const dj2 = await doctorVisit(
        "MR3_TODAY",
        "Dj2",
        doctorForm(1, [
          answerOf("V1_Q1", "CLINICAL_FORMAL"),
          answerOf("V1_Q2", "ACADEMIC_MATERIAL"),
          answerOf("V1_Q3", "HIGH_FRICTION"),
          answerOf("V1_Q4", "FAST_CLINICAL"),
          answerOf("V1_Q5", "RUSHED_RESTLESS"),
        ]),
      );
      const missed = visitItem(await h.targetOf("MR3_TODAY", "Mg1"), {
        status: "DID_NOT_MEET",
        met: false,
        did_not_meet_reason: "Doctor on leave",
        sniper_fix: sniperFix(MG_PIN, 0, 10),
        didNotMeetDetails: { category: "NOT_AVAILABLE", reasonCode: "ON_LEAVE" },
      });
      // Synced 31 minutes after the form was submitted: the ASM can no longer decide it.
      const late = await doctorVisit(
        "MR3_TODAY",
        "Mg2",
        doctorForm(1, V1_EVIDENCE.map(([q, o]) => answerOf(q, o)), { formOpenedAt: iso(-31 * 60 - 200), formSubmittedAt: iso(-31 * 60) }),
        { sniper_fix: sniperFix(MG_PIN, 0, 10) },
      );
      const mg3 = await doctorVisit(
        "MR3_TODAY",
        "Mg3",
        doctorForm(1, [
          answerOf("V1_Q1", "WARM_CONVERSATIONAL"),
          answerOf("V1_Q2", "ACADEMIC_MATERIAL"),
          answerOf("V1_Q3", "MANAGED_ACCESSIBLE"),
          answerOf("V1_Q4", "FAST_CLINICAL"),
          answerOf("V1_Q5", "PASSIVE_POLITE"),
        ]),
        { sniper_fix: sniperFix(MG_PIN, 0, 10) },
      );
      for (const r of await h.sync("MR3", [dj1, dj2, missed, late, mg3])) accepted(r);

      joint.dj1 = await logIdOf(dj1.client_uuid);
      joint.dj2 = await logIdOf(dj2.client_uuid);
      joint.missed = await logIdOf(missed.client_uuid);
      joint.late = await logIdOf(late.client_uuid);
      joint.mg3 = await logIdOf(mg3.client_uuid);
      const rows = await owner<Json>(
        "SELECT id, is_joint_visit, asm_verified_status, asm_verified_by FROM public.doctor_visit_logs WHERE id = ANY($1::uuid[])",
        [[joint.dj1, joint.dj2, joint.missed, joint.late, joint.mg3]],
      );
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      assert.deepEqual(byId[joint.dj1!], { id: joint.dj1, is_joint_visit: true, asm_verified_status: "PENDING_ASM", asm_verified_by: null });
      assert.equal(byId[joint.dj2!]!.asm_verified_status, "PENDING_ASM");
      assert.equal(byId[joint.mg3!]!.asm_verified_status, "PENDING_ASM");
      assert.deepEqual(byId[joint.late!], { id: joint.late, is_joint_visit: true, asm_verified_status: "EXPIRED_SOLO", asm_verified_by: null });
      assert.equal(byId[joint.missed!]!.is_joint_visit, true);
      assert.equal(byId[joint.missed!]!.asm_verified_status, "NOT_APPLICABLE");
      assert.equal(Number((await reliabilityOf("MR3"))!.reliability_r), 0.7);
    });

    it("the database lets only the joint ASM decide, once, consistently with the measured distance", async () => {
      await h.dbRejects(
        h.as("MR3", (c) => c.query("UPDATE public.doctor_visit_logs SET asm_verified_status = 'VERIFIED' WHERE id = $1", [joint.dj1])),
        "42501",
        "ASM_VERIFICATION_ONE_WAY",
      );
      await h.dbRejects(
        h.as("ASM2", (c) =>
          c.query(
            `UPDATE public.doctor_visit_logs
             SET asm_verified_status = 'VERIFIED', asm_verified_by = $2, asm_distance_m = 400, asm_radius_limit_m = 250,
                 asm_within_radius = true
             WHERE id = $1`,
            [joint.dj2, h.uid("ASM2")],
          ),
        ),
        "23514",
        /violates check constraint/,
      );
      await h.dbRejects(
        h.as("ASM2", (c) =>
          c.query("UPDATE public.doctor_visit_logs SET asm_verified_status = 'ASM_DISPUTED', asm_verified_by = $2 WHERE id = $1", [
            joint.dj2,
            h.uid("ASM2"),
          ]),
        ),
        "42501",
        "ASM_VERIFICATION_ONE_WAY",
      );
      await h.dbRejects(
        h.as("ASM2", (c) =>
          c.query("UPDATE public.doctor_visit_logs SET asm_verified_status = 'SOLO_FALLBACK', asm_verified_by = $2 WHERE id = $1", [
            joint.dj2,
            h.uid("ASM1"),
          ]),
        ),
        "42501",
        /row-level security|ASM_VERIFICATION_ONE_WAY/,
      );
      const { rowCount } = await h.as("ASM1", (c) =>
        c.query(
          "UPDATE public.doctor_visit_logs SET asm_verified_status = 'ASM_DISPUTED', asm_verified_by = $2, asm_dispute_reason_code = 'DOCTOR_NOT_MET' WHERE id = $1",
          [joint.dj1, h.uid("ASM1")],
        ),
      );
      assert.equal(rowCount, 0, "another ASM's team is invisible to the verification policy");
      const { rowCount: decidedAgain } = await h.as("ASM2", (c) =>
        c.query("UPDATE public.doctor_visit_logs SET asm_verified_status = 'SOLO_FALLBACK', asm_verified_by = $2 WHERE id = $1", [
          joint.late,
          h.uid("ASM2"),
        ]),
      );
      assert.equal(decidedAgain, 0, "an EXPIRED_SOLO visit is out of PENDING_ASM for good");
      for (const id of [joint.dj1!, joint.dj2!]) assert.equal((await asmStateOf(id)).asm_verified_status, "PENDING_ASM");
    });

    it("request validation: the action shape, position only with a confirmation, a reason only with a dispute", async () => {
      const near = { action: "CONFIRM_PRESENT", lat: northOf(PIN.lat, 100), lng: PIN.lon };
      h.fails(await h.call("MR3", "POST", path(joint.dj1!), near), 403, "FORBIDDEN");
      h.fails(await h.call("CEO", "POST", path(joint.dj1!), near), 403, "FORBIDDEN");
      h.fails(await h.call("ASM1", "POST", path(joint.dj1!), near), 404, "VISIT_LOG_NOT_FOUND");
      for (const bad of [
        { confirmed: true, lat: PIN.lat, lng: PIN.lon },
        { action: "CONFIRM_PRESENT" },
        { action: "CONFIRM_PRESENT", lat: PIN.lat },
        { ...near, extra: 1 },
        { action: "DISPUTE_FAKE" },
        { action: "DISPUTE_FAKE", disputeReasonCode: "NOT_A_REASON" },
        { action: "DISPUTE_FAKE", disputeReasonCode: "DOCTOR_NOT_MET", disputeNote: "x".repeat(501) },
        { action: "COULD_NOT_ATTEND", disputeReasonCode: "DOCTOR_NOT_MET" },
        { action: "COULD_NOT_ATTEND", disputeNote: "stuck in traffic" },
        { action: "MISMATCH" },
      ]) {
        h.fails(await h.call("ASM2", "POST", path(joint.dj1!), bad), 400, "VALIDATION_ERROR");
      }
      h.fails(await h.call("ASM2", "POST", path(joint.missed!), near), 409, "NOT_A_JOINT_VISIT");
      assert.equal((await asmStateOf(joint.dj1!)).asm_verified_status, "PENDING_ASM");
    });

    it("CONFIRM_PRESENT within the radius is VERIFIED (+0.05 R) and can never be decided again", async () => {
      const near = { action: "CONFIRM_PRESENT", lat: northOf(PIN.lat, 100), lng: PIN.lon };
      const verified = JointVisitVerifyResponseSchema.parse(h.ok(await h.call("ASM2", "POST", path(joint.dj1!), near)));
      assert.equal(verified.asmVerifiedStatus, "VERIFIED");
      assert.equal(verified.asmDistanceM, 100);
      assert.equal(verified.asmWithinRadius, true);
      assert.equal(verified.asmRadiusLimitM, 250);
      assert.equal(verified.asmDisputeReasonCode, null);
      assert.equal(verified.mrReliabilityR, 0.75, "0.70 prior + 0.05 ASM-confirmed joint visit");
      for (const again of [near, { action: "COULD_NOT_ATTEND" }, { action: "DISPUTE_FAKE", disputeReasonCode: "DOCTOR_NOT_MET" }]) {
        h.fails(await h.call("ASM2", "POST", path(joint.dj1!), again), 409, "JOINT_VISIT_ALREADY_DECIDED");
      }
      assert.deepEqual(await asmStateOf(joint.dj1!), {
        asm_verified_status: "VERIFIED", asm_verified_by: h.uid("ASM2"), asm_distance_m: 100, asm_within_radius: true,
        asm_radius_limit_m: 250, asm_dispute_reason_code: null, asm_dispute_note: null, stamped: true,
        is_quarantined: false, q: 1, quarantine_reasons: [],
      });
      assert.equal((await owner<Json>("SELECT count(*)::int AS n FROM public.rbm_integrity_alerts"))[0]!.n, 0);
    });

    it("CONFIRM_PRESENT beyond the radius is ASM_AWAY_CONFIRMED: neutral for the MR, a red flag for the RBM", async () => {
      const far = JointVisitVerifyResponseSchema.parse(
        h.ok(await h.call("ASM2", "POST", path(joint.mg3!), { action: "CONFIRM_PRESENT", lat: northOf(MG_PIN.lat, 400), lng: MG_PIN.lon })),
      );
      assert.equal(far.asmVerifiedStatus, "ASM_AWAY_CONFIRMED");
      assert.equal(far.asmDistanceM, 400);
      assert.equal(far.asmWithinRadius, false);
      assert.equal(far.asmRadiusLimitM, 250);
      assert.equal(far.mrReliabilityR, 0.75, "no bonus and no penalty");

      const state = await asmStateOf(joint.mg3!);
      assert.equal(state.asm_verified_status, "ASM_AWAY_CONFIRMED");
      assert.equal(state.asm_within_radius, false);
      assert.equal(state.is_quarantined, false, "the MR's visit stands");
      const alerts = await owner<Json>(
        "SELECT alert_type, visit_log_id, asm_user_id, mr_user_id, doctor_id, asm_distance_m, radius_limit_m, status FROM public.rbm_integrity_alerts",
      );
      assert.deepEqual(alerts, [
        {
          alert_type: "ASM_AWAY_JOINT_CONFIRM", visit_log_id: joint.mg3, asm_user_id: h.uid("ASM2"), mr_user_id: h.uid("MR3"),
          doctor_id: h.ent.Mg3, asm_distance_m: 400, radius_limit_m: 250, status: "OPEN",
        },
      ]);
      const visible = async (who: string) =>
        h.as(who, async (c) => (await c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.rbm_integrity_alerts")).rows[0]!.n);
      assert.equal(await visible("RBM1"), 1);
      assert.equal(await visible("SM"), 1);
      for (const who of ["ASM2", "MR3", "CEO", "RBM2", "ASM1"]) assert.equal(await visible(who), 0, who);
    });

    it("COULD_NOT_ATTEND is a neutral SOLO_FALLBACK", async () => {
      const soloId = await seedJointLog("Dj1", 5);
      const solo = JointVisitVerifyResponseSchema.parse(h.ok(await h.call("ASM2", "POST", path(soloId), { action: "COULD_NOT_ATTEND" })));
      assert.equal(solo.asmVerifiedStatus, "SOLO_FALLBACK");
      assert.equal(solo.asmDistanceM, null);
      assert.equal(solo.asmWithinRadius, null);
      assert.equal(solo.mrReliabilityR, 0.75, "no bonus and no penalty");
      const state = await asmStateOf(soloId);
      assert.equal(state.asm_verified_by, h.uid("ASM2"));
      assert.equal(state.stamped, true);
      assert.equal(state.is_quarantined, false);
    });

    it("DISPUTE_FAKE quarantines the visit and its answers, rolls the doctor's stage back and costs the MR 0.10", async () => {
      const stageOf = async () =>
        (await owner<{ s: number }>("SELECT completed_visit_stage AS s FROM public.doctors WHERE id = $1", [h.ent.Dj2]))[0]!.s;
      assert.equal(await stageOf(), 1);
      assert.equal((await snapshotOf("Dj2"))!.effective_answer_count, 5);

      const disputed = JointVisitVerifyResponseSchema.parse(
        h.ok(
          await h.call("ASM2", "POST", path(joint.dj2!), {
            action: "DISPUTE_FAKE",
            disputeReasonCode: "BLIND_OR_FAKE_ANSWERS",
            disputeNote: "  Answers filled at the tea stall  ",
          }),
        ),
      );
      assert.equal(disputed.asmVerifiedStatus, "ASM_DISPUTED");
      assert.equal(disputed.asmDisputeReasonCode, "BLIND_OR_FAKE_ANSWERS");
      assert.equal(disputed.asmDistanceM, null);
      assert.equal(disputed.mrReliabilityR, 0.65, "0.75 - 0.10 dispute penalty");

      assert.deepEqual(await asmStateOf(joint.dj2!), {
        asm_verified_status: "ASM_DISPUTED", asm_verified_by: h.uid("ASM2"), asm_distance_m: null, asm_within_radius: null,
        asm_radius_limit_m: null, asm_dispute_reason_code: "BLIND_OR_FAKE_ANSWERS", asm_dispute_note: "Answers filled at the tea stall",
        stamped: true, is_quarantined: true, q: 0, quarantine_reasons: ["ASM_DISPUTED"],
      });
      const answers = await owner<Json>(
        "SELECT bool_and(is_quarantined) AS all_quarantined, max(quality_multiplier_q)::float8 AS max_q, count(*)::int AS n FROM public.doctor_visit_answers WHERE visit_log_id = $1",
        [joint.dj2],
      );
      assert.deepEqual(answers[0], { all_quarantined: true, max_q: 0, n: 5 });
      assert.equal(await stageOf(), 0, "no clean MET visit is left for Dj2");
      assert.equal((await snapshotOf("Dj2"))!.effective_answer_count, 0, "the doctor profile was recomputed without the disputed answers");

      const mr3 = await reliabilityOf("MR3");
      assert.equal(mr3!.joint_verified_count, 1);
      assert.equal(mr3!.joint_disputed_count, 1, "ASM_AWAY_CONFIRMED, SOLO_FALLBACK and EXPIRED_SOLO are never penalised");
      assert.equal(mr3!.breakdown_json.penalties.jointDisputed, 0.1);
      assert.equal((await owner<Json>("SELECT count(*)::int AS n FROM public.rbm_integrity_alerts"))[0]!.n, 1, "a dispute raises no RBM alert");
    });

    it("every action is refused after the 30-minute window: the visit becomes EXPIRED_SOLO (committed) and the call is 409", async () => {
      const stale = await seedJointLog("Mg1", 31);
      assert.equal((await asmStateOf(stale)).asm_verified_status, "PENDING_ASM");
      h.fails(
        await h.call("ASM2", "POST", path(stale), { action: "CONFIRM_PRESENT", lat: MG_PIN.lat, lng: MG_PIN.lon }),
        409,
        "JOINT_VISIT_WINDOW_EXPIRED",
      );
      assert.deepEqual(await asmStateOf(stale), {
        asm_verified_status: "EXPIRED_SOLO", asm_verified_by: null, asm_distance_m: null, asm_within_radius: null,
        asm_radius_limit_m: null, asm_dispute_reason_code: null, asm_dispute_note: null, stamped: false,
        is_quarantined: false, q: 1, quarantine_reasons: [],
      });
      h.fails(await h.call("ASM2", "POST", path(stale), { action: "COULD_NOT_ATTEND" }), 409, "JOINT_VISIT_ALREADY_DECIDED");
      h.fails(
        await h.call("ASM2", "POST", path(joint.late!), { action: "DISPUTE_FAKE", disputeReasonCode: "CLINIC_CLOSED" }),
        409,
        "JOINT_VISIT_ALREADY_DECIDED",
      );
      assert.equal((await asmStateOf(joint.late!)).asm_verified_status, "EXPIRED_SOLO");
      assert.equal(Number((await reliabilityOf("MR3"))!.reliability_r), 0.65);
    });

    it("reliability reads are subtree-scoped, and Joint Visit outcomes stay hidden from the MR and the CEO", async () => {
      const mine = `/api/mrs/${h.uid("MR3")}/reliability`;
      for (const who of ["ASM2", "RBM1", "SM"]) {
        const body = MrReliabilityResponseSchema.parse(h.ok(await h.call(who, "GET", mine)));
        assert.equal(body.reliabilityR, 0.65, who);
        assert.equal(body.jointVerifiedCount, 1, who);
        assert.equal(body.jointDisputedCount, 1, who);
        assert.equal(body.breakdown.bonuses.jointVerified, 0.05, who);
        assert.equal(body.breakdown.penalties.jointDisputed, 0.1, who);
      }
      const ceo = MrReliabilityResponseSchema.parse(h.ok(await h.call("CEO", "GET", mine)));
      assert.equal(ceo.reliabilityR, 0.65);
      assert.equal(ceo.jointVerifiedCount, null);
      assert.equal(ceo.jointDisputedCount, null);
      assert.equal(ceo.breakdown.penalties.jointDisputed, null);

      const self = MrReliabilityResponseSchema.parse(h.ok(await h.call("MR3", "GET", "/api/me/reliability")));
      assert.equal(self.mrId, h.uid("MR3"));
      assert.equal(self.jointVerifiedCount, null);
      assert.equal(self.breakdown.bonuses.jointVerified, null);

      h.fails(await h.call("ASM1", "GET", mine), 404, "MR_NOT_FOUND");
      h.fails(await h.call("ASM2", "GET", `/api/mrs/${h.uid("ASM2")}/reliability`), 404, "MR_NOT_FOUND");
      h.fails(await h.call("MR3", "GET", mine), 403, "FORBIDDEN");
      h.fails(await h.call("ASM2", "GET", "/api/me/reliability"), 403, "FORBIDDEN");

      const fresh = MrReliabilityResponseSchema.parse(h.ok(await h.call("ASM1", "GET", `/api/mrs/${h.uid("MR4")}/reliability`)));
      assert.equal(fresh.reliabilityR, 0.7, "an MR with no evidence sits at the prior");
      assert.equal(fresh.computedAt, null);
    });
  });

  describe("chemist CV-2 / RCPA rescore, once per batch", () => {
    const V3_CV2 = [
      answerOf("V3_Q1", "NO_SINGLE_MAIN_BRAND"),
      answerOf("V3_Q2", "STRICTLY_BIG_BRANDS"),
      answerOf("V3_Q3", "LOCKED_IN"),
      answerOf("V3_Q4", "LOW_RARELY_SEEN"),
      answerOf("V3_Q5", "YES_REGULARLY", "DOCTOR_SAID"),
    ];

    const installProbe = () =>
      h.database.pg.exec(
        `CREATE TABLE public.score_recompute_probe (kind text NOT NULL, entity_id uuid NOT NULL);
         CREATE FUNCTION public.probe_score_recompute() RETURNS trigger
         LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
         BEGIN
           INSERT INTO public.score_recompute_probe (kind, entity_id)
           VALUES (TG_ARGV[0], COALESCE(to_jsonb(NEW) ->> 'mr_id', to_jsonb(NEW) ->> 'doctor_id')::uuid);
           RETURN NEW;
         END;
         $fn$;
         CREATE TRIGGER probe_mr_reliability AFTER INSERT OR UPDATE ON public.mr_reliability_scores
           FOR EACH ROW EXECUTE FUNCTION public.probe_score_recompute('MR');
         CREATE TRIGGER probe_doctor_profile AFTER INSERT OR UPDATE ON public.doctor_profile_snapshots
           FOR EACH ROW EXECUTE FUNCTION public.probe_score_recompute('DOCTOR');
         GRANT EXECUTE ON FUNCTION public.probe_score_recompute() TO app_admin`,
      );
    const dropProbe = async () => {
      await owner("DROP TRIGGER IF EXISTS probe_mr_reliability ON public.mr_reliability_scores");
      await owner("DROP TRIGGER IF EXISTS probe_doctor_profile ON public.doctor_profile_snapshots");
      await owner("DROP FUNCTION IF EXISTS public.probe_score_recompute()");
      await owner("DROP TABLE IF EXISTS public.score_recompute_probe");
    };

    it("a chemist CV-2 sync refreshes the linked doctor's snapshot, and a multi-visit batch rescores each MR and doctor once", async () => {
      await owner(
        `INSERT INTO public.doctor_chemist_links
           (doctor_id, chemist_id, link_tier, distance_meters, status, requested_by, approved_by, approved_at)
         VALUES ($1, $2, 'PRIMARY', 0, 'ACTIVE', $3, $3, now())`,
        [h.ent.Gon50, h.ent.Chon, h.uid("ASM1")],
      );
      await seedStage("Gon50", 2);
      await installProbe();
      try {
        assert.equal(await snapshotOf("Gon50"), undefined);
        const gon50 = await doctorVisit("MR1_TODAY", "Gon50", doctorForm(3, V3_CV2));
        const qz0 = await doctorVisit("MR1_TODAY", "Qz0", doctorForm(1, V1_ALT));
        const chemist = visitItem(await h.targetOf("MR1_TODAY", "Chon"), {
          chemistAuditExecution: {
            linkedDoctorRcpa: [{ doctorId: h.ent.Gon50, writesDravya: "NOT_SEEN" }],
            topCompetitorBrand: "Dolo 650",
            competitorIssue: "NONE",
            shelfStocks: [{ productId: h.ids.P1, status: "NEVER_STOCKED" }],
            dravyaCounterIssue: "NONE",
            formOpenedAt: iso(-200),
            formSubmittedAt: iso(-100),
          },
        });
        for (const result of await h.sync("MR1", [gon50, qz0, chemist])) accepted(result);

        const [claim] = await owner<Json>(
          "SELECT is_quarantined, quality_multiplier_q, conflict_codes FROM public.doctor_visit_answers WHERE doctor_id = $1 AND question_code = 'V3_Q5'",
          [h.ent.Gon50],
        );
        assert.equal(claim!.is_quarantined, true);
        assert.equal(Number(claim!.quality_multiplier_q), 0);
        assert.deepEqual(claim!.conflict_codes, ["CV_2_CHEMIST_CONTRADICTION"]);

        const snapshot = await snapshotOf("Gon50");
        assert.ok(snapshot, "the chemist check rescored the linked doctor");
        assert.equal(snapshot.effective_answer_count, 4, "the quarantined V3_Q5 claim is no longer evidence");
        assert.equal(snapshot.dravya_stage, "AWARE");
        assert.equal(snapshot.tier, "B");
        assert.equal(snapshot.confidence, "INSUFFICIENT_DATA");
        assert.equal(snapshot.primary_profile, null);
        assert.deepEqual(await summaryOf("Gon50"), { primary_profile: null, doctor_tier: "B", dravya_stage: "AWARE" });
        const [rcpa] = await owner<Json>(
          "SELECT writes_dravya FROM public.chemist_doctor_rcpa WHERE doctor_id = $1",
          [h.ent.Gon50],
        );
        assert.equal(rcpa!.writes_dravya, "NOT_SEEN");
        assert.equal((await reliabilityOf("MR1"))!.cv2_mismatch_count, 1);

        const writes = await owner<{ kind: string; entity_id: string; n: number }>(
          "SELECT kind, entity_id, count(*)::int AS n FROM public.score_recompute_probe GROUP BY kind, entity_id",
        );
        const countOf = (kind: string, id: string) => writes.find((row) => row.kind === kind && row.entity_id === id)?.n ?? 0;
        assert.equal(writes.length, 3, JSON.stringify(writes));
        assert.equal(countOf("MR", h.uid("MR1")), 1, "three events, one MR reliability pass");
        assert.equal(countOf("DOCTOR", h.ent.Gon50!), 1, "the visit and the RCPA / CV-2 check share one profile pass");
        assert.equal(countOf("DOCTOR", h.ent.Qz0!), 1);
      } finally {
        await dropProbe();
      }
    });
  });

  describe("POST /api/admin/recompute-scores", () => {
    it("is CEO-only and strict; a full rebuild is idempotent and applies hysteresis against the stored primary", async () => {
      h.fails(await h.call("MR1", "POST", "/api/admin/recompute-scores", {}), 403, "FORBIDDEN");
      h.fails(await h.call("SM", "POST", "/api/admin/recompute-scores", {}), 403, "FORBIDDEN");
      h.fails(await h.call("CEO", "POST", "/api/admin/recompute-scores", { all: true }), 400, "VALIDATION_ERROR");

      const before = await reliabilityOf("MR1");
      const body = RecomputeScoresResponseSchema.parse(h.ok(await h.call("CEO", "POST", "/api/admin/recompute-scores", {})));
      assert.equal(body.mrsRecomputed, 2, "MR1 and MR3 have evidence");
      const [doctors] = await owner<{ n: number }>("SELECT count(DISTINCT doctor_id)::int AS n FROM public.doctor_visit_logs");
      assert.equal(body.doctorsRecomputed, doctors!.n);

      const after = await reliabilityOf("MR1");
      assert.equal(after!.reliability_r, before!.reliability_r);
      assert.equal(Number((await reliabilityOf("MR3"))!.reliability_r), 0.65);
      const gon20 = await snapshotOf("Gon20");
      assert.equal(gon20!.primary_profile, "EVIDENCE_DRIVEN");
      assert.equal(gon20!.hysteresis_state, "RETAINED");
    });
  });
});
