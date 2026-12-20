import "./support/quiet.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  ChemistVisitRecapsResponseSchema,
  contradictionRuleOf,
  DoctorVisitRecapsResponseSchema,
  formatProfilingSummary,
  getQuestionsForStage,
  MrSummaryResponseSchema,
  NOT_OBSERVED_OPTION_CODE,
  QUESTION_BANK_VERSION,
  routeWeekStart,
  type Question,
} from "@dravya/shared";
import { closingItem, createFieldHarness, iso, visitItem, type Harness, type Json } from "./support/field-harness.ts";

const DAY_MS = 86_400_000;

const plainOptions = (q: Question) =>
  q.options.filter((o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp);

/** The five answers of a stage; `variant` picks a different real option per question, `over` sets single options. */
const stageAnswers = (stage: number, variant: number, over: Record<string, string> = {}): Json[] =>
  getQuestionsForStage(stage).map((q) => {
    const options = plainOptions(q);
    return { questionCode: q.code, optionCode: over[q.code] ?? options[variant % options.length]!.code, sourceTag: "SAW_MYSELF" };
  });

const profilingOf = (stage: number, answers: Json[]) =>
  formatProfilingSummary({ visitStage: stage, answers: answers.map((a) => ({ questionCode: a.questionCode, optionCode: a.optionCode })) });

/** Response fields that must never reach a recap: profiling, flags, Q / R, GPS and who-visited internals. */
const FORBIDDEN = /conflict|quarantin|quality|reliab|latitude|longitude|sniper|watermark|profiling|answers|option_code|question|visit_stage|deviation|mr_name|mr_user_id|CX_|V[1-9]_Q[1-5]/i;

const DIVERTED_STOP_KEYS = [
  "entity_id", "entity_name", "entity_type", "micro_area_name", "occurred_at", "reason", "reason_code", "status", "target_id", "visit_id",
];

/**
 * Pre-Gate 3 over real Express HTTP against PGlite with forced RLS. MR1 works today's route in BLR Area 1 (Areas:
 * BLR_A1 = "Bengaluru JAY"); then ASM1 hands the Area to MR4 and MR4 reads MR1's history through migration 0024.
 * One scenario runs top to bottom.
 */
describe("Pre-Gate 3: single-day EOD detail and territory-safe visit recaps (HTTP + PGlite)", () => {
  let h: Harness;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const report = async (who: string, query: string) => {
    const body = h.ok(await h.call(who, "GET", `/api/reports/mr-summary?${query}`));
    MrSummaryResponseSchema.parse(body);
    return body;
  };
  const dayOf = (daysAgo: number) => new Date(Date.parse(`${h.today}T00:00:00Z`) - daysAgo * DAY_MS).toISOString().slice(0, 10);
  const mr1Day = (date = h.today) => `mrId=${h.uid("MR1")}&from=${date}&to=${date}`;
  const byDoctor = (eod: Json) => Object.fromEntries((eod.doctor_visits as Json[]).map((v) => [v.doctor_id as string, v]));

  const gon20Answers = () => stageAnswers(1, 0);
  const gon50Answers = () => stageAnswers(4, 1, { V4_Q3: "FIVE_PLUS_MIN" });

  const doctorForm = (stage: number, answers: Json[], at: number, over: Json = {}): Json => ({
    questionBankVersion: QUESTION_BANK_VERSION,
    visitStage: stage,
    timeSpent: "THREE_TO_FIVE_MIN",
    evidenceLadder: 2,
    productsDetailedIds: [h.ids.P1],
    samplesGiven: [],
    nextStepAgreed: "FOLLOW_UP_VISIT",
    answers,
    formOpenedAt: iso(at - 100),
    formSubmittedAt: iso(at),
    ...over,
  });
  const syncAt = async (key: string, payload: Json, at: number) => {
    const item = visitItem(await h.targetOf("MR1_TODAY", key), payload, { occurred_at: iso(at) });
    assert.deepEqual((await h.sync("MR1", [item]))[0], { client_uuid: item.client_uuid, status: "ACCEPTED" });
  };

  const gon20Mr =
    "Dr. Field Gon20 spent 1–3 min with you, engaged well, and committed to a trial. You discussed Paracetamol 650 and Cough Syrup. " +
    "You left 5 units of Paracetamol 650 and 2 units of Cough Syrup as samples. POB recorded: ₹1,500. Next step agreed: Follow-up visit.";
  const gon20ThirdPerson = (subject: string) =>
    `${subject} spent 1–3 min with Dr. Field Gon20 (engaged, committed to a trial). Discussed Paracetamol 650 and Cough Syrup. ` +
    "Left 5 units of Paracetamol 650 and 2 units of Cough Syrup as samples. POB recorded: ₹1,500. Next step agreed: Follow-up visit.";

  before(async () => {
    h = await createFieldHarness();
    await owner("UPDATE public.doctors SET is_dispensing = true WHERE id = $1", [h.ent.Gon20]);
    // Gon50 is due Visit 4, so its Visit 4 below is in sequence.
    await owner("UPDATE public.doctors SET completed_visit_stage = 3 WHERE id = $1", [h.ent.Gon50]);
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));

    await syncAt(
      "Gon20",
      {
        doctorVisitExecution: doctorForm(1, gon20Answers(), -3000, {
          timeSpent: "ONE_TO_THREE_MIN",
          evidenceLadder: 4,
          productsDetailedIds: [h.ids.P1, h.ids.P2],
          samplesGiven: [{ productId: h.ids.P1, units: 5 }, { productId: h.ids.P2, units: 2 }],
          dispensingPobAmountInr: 1500,
          privateNote: "Prefers visits after 10 AM; ask about the nebuliser camp",
        }),
      },
      -3000,
    );
    // Visit 4 with under one minute against "five minutes or more": a CX_CORE_TIME coaching note.
    await syncAt(
      "Gon50",
      {
        doctorVisitExecution: doctorForm(4, gon50Answers(), -2400, {
          timeSpent: "UNDER_1_MIN",
          samplesGiven: [{ productId: h.ids.P1, units: 3 }],
          nextStepAgreed: "TRIAL_CHECK",
        }),
      },
      -2400,
    );
    await syncAt(
      "Gwm45",
      {
        status: "DID_NOT_MEET",
        met: false,
        did_not_meet_reason: "In surgery",
        didNotMeetDetails: { category: "NOT_AVAILABLE", reasonCode: "DOCTOR_IN_SURGERY", note: "Back after 4 PM" },
      },
      -1800,
    );
    await syncAt("Gwmns", { doctorVisitExecution: doctorForm(1, stageAnswers(1, 2), -1200, { privateNote: "Mock GPS visit" }), gpsMocked: true }, -1200);
    await syncAt(
      "Clnk",
      {
        chemistAuditExecution: {
          linkedDoctorRcpa: [{ doctorId: h.ent.Dlinked, writesDravya: "REGULARLY" }],
          topCompetitorBrand: "Dolo 650",
          competitorIssue: "NONE",
          shelfStocks: [
            { productId: h.ids.P1, status: "IN_STOCK", shelfUnits: 10 },
            { productId: h.ids.P2, status: "OUT_OF_STOCK" },
          ],
          dravyaCounterIssue: "NONE",
          pobAmountInr: 5000,
          formOpenedAt: iso(-700),
          formSubmittedAt: iso(-600),
        },
      },
      -600,
    );
    // Two manual diverts (synced newest first) and two end-of-day closes of still-planned targets.
    const closings = [
      { ...closingItem("MR_DIVERTED", await h.targetOf("MR1_TODAY", "Sdiv"), { divert_reason: "Road / Access Issue" }), occurred_at: iso(-400) },
      { ...closingItem("MR_DIVERTED", await h.targetOf("MR1_TODAY", "Yel1"), { divert_reason: "Clinic Closed: shutter down" }), occurred_at: iso(-900) },
      { ...closingItem("EOD_AUTO_DIVERT", await h.targetOf("MR1_TODAY", "Eod2")), occurred_at: iso(-100) },
      { ...closingItem("EOD_AUTO_DIVERT", await h.targetOf("MR1_TODAY", "Eod1")), occurred_at: iso(-90) },
    ];
    for (const result of await h.sync("MR1", closings)) assert.equal(result.status, "ACCEPTED");
  });
  after(async () => {
    await h.close();
  });

  describe("GET /api/reports/mr-summary single-day eod_detail", () => {
    it("MR: 2nd-person summaries, bag rollup, private notes and chemist audits; never profiling_summary or coaching_notes", async () => {
      for (const query of [`from=${h.today}&to=${h.today}`, mr1Day()]) {
        const body = await report("MR1", query);
        assert.equal("coaching_notes" in body, false, query);
        const eod = body.eod_detail as Json;
        assert.ok(eod, `eod_detail missing for ${query}`);

        assert.ok(eod.day_header.started_at);
        assert.deepEqual(
          { ...eod.day_header, started_at: null },
          { date: h.today, area_names: ["Bengaluru JAY"], route_plan_id: h.route.MR1_TODAY, route_status: "IN_PROGRESS", started_at: null, ended_at: null, eod_note: null },
        );
        assert.deepEqual(eod.day_kpis, { doctors_met: 3, doctors_did_not_meet: 1, chemists_audited: 1, chemists_did_not_meet: 0 });
        assert.deepEqual(eod.bag_rollup, {
          samples: [
            { product_id: h.ids.P2, product_name: "Cough Syrup", total_units: 2 },
            { product_id: h.ids.P1, product_name: "Paracetamol 650", total_units: 8 },
          ],
          pob: { doctor_total_inr: 1500, chemist_total_inr: 5000 },
        });

        assert.deepEqual(
          (eod.doctor_visits as Json[]).map((v) => v.doctor_id),
          [h.ent.Gon20, h.ent.Gon50, h.ent.Gwm45, h.ent.Gwmns],
          "oldest first",
        );
        const visits = byDoctor(eod);
        assert.equal(visits[h.ent.Gon20!]!.core_summary, gon20Mr);
        assert.equal(visits[h.ent.Gon20!]!.private_note, "Prefers visits after 10 AM; ask about the nebuliser camp");
        assert.equal(visits[h.ent.Gon20!]!.micro_area_name, "Block 1");
        assert.equal(visits[h.ent.Gon20!]!.visit_status, "ON_SITE");
        assert.equal(
          visits[h.ent.Gon50!]!.core_summary,
          "Dr. Field Gon50 spent under 1 min with you and engaged well. You discussed Paracetamol 650. " +
            "You left 3 units of Paracetamol 650 as samples. No POB recorded. Next step agreed: Trial check.",
        );
        assert.deepEqual(
          { outcome: visits[h.ent.Gwm45!]!.outcome, core: visits[h.ent.Gwm45!]!.core_summary, note: visits[h.ent.Gwm45!]!.private_note },
          { outcome: "DID_NOT_MEET", core: "Could not meet Dr. Field Gwm45 (Doctor in surgery: Back after 4 PM).", note: null },
        );
        assert.ok(visits[h.ent.Gwm45!]!.visit_log_id, "a Did Not Meet with details has a form");
        for (const v of eod.doctor_visits as Json[]) assert.equal("profiling_summary" in v, false, "an MR never receives profiling");

        const text = JSON.stringify(body);
        for (const q of [...getQuestionsForStage(1), ...getQuestionsForStage(4)]) assert.equal(text.includes(q.prompt), false, q.code);
        assert.doesNotMatch(text, /CX_|conflict|quarantin/);

        const audits = eod.chemist_audits as Json[];
        for (const a of audits) assert.ok(a.occurred_at && a.visit_id && a.audit_id);
        assert.deepEqual(
          audits.map(({ occurred_at: _at, visit_id: _visit, audit_id: _audit, ...rest }) => rest),
          [
            {
              chemist_id: h.ent.Clnk,
              chemist_name: "Pharmacy Clnk",
              micro_area_name: "Block 1",
              outcome: "MET",
              visit_status: "ON_SITE",
              audit_summary:
                "You checked shelf stock for 2 products at Pharmacy Clnk. In stock: Paracetamol 650 (10 units). Out of stock: Cough Syrup. " +
                "Chemist sees Dravya prescriptions regularly from Dr. Field Dlinked. POB recorded: ₹5,000.",
              is_ad_hoc: false,
              deviation_status: null,
            },
          ],
        );
        // Every chemist rupee in the bag is traceable to the audit card that recorded it.
        assert.equal(eod.bag_rollup.pob.chemist_total_inr, 5000);
        assert.ok(audits.every((a) => a.audit_summary.endsWith("POB recorded: ₹5,000.")));
      }
    });

    it("diverted_stops: manual diverts oldest first with the MR's reason, then end-of-day closes in stop order; reconciles with the KPIs", async () => {
      const expected = [
        ["Yel1", "MR_DIVERTED", null, "Clinic Closed: shutter down"],
        ["Sdiv", "MR_DIVERTED", null, "Road / Access Issue"],
        ["Eod1", "EOD_AUTO_DIVERT", "ROUTE_ENDED", null],
        ["Eod2", "EOD_AUTO_DIVERT", "ROUTE_ENDED", null],
      ].map(([key, status, code, reason]) => ({ entity_id: h.ent[key!], entity_name: `Dr. Field ${key}`, status, reason_code: code, reason }));
      let mrStops: Json[] | null = null;
      for (const who of ["MR1", "ASM1", "RBM1", "SM", "CEO"]) {
        const body = await report(who, who === "MR1" ? `from=${h.today}&to=${h.today}` : mr1Day());
        const stops = body.eod_detail.diverted_stops as Json[];
        assert.deepEqual(
          stops.map((s) => ({ entity_id: s.entity_id, entity_name: s.entity_name, status: s.status, reason_code: s.reason_code, reason: s.reason })),
          expected,
          who,
        );
        assert.equal(stops.length, body.totals.mr_diverted + body.totals.eod_auto_divert, `${who}: reconciles with the KPI counts`);
        assert.deepEqual([body.totals.mr_diverted, body.totals.eod_auto_divert], [2, 2], who);
        for (const s of stops) {
          assert.deepEqual(Object.keys(s).sort(), DIVERTED_STOP_KEYS, who);
          assert.equal(s.entity_type, "DOCTOR");
          assert.equal(s.micro_area_name, "Block 1");
          assert.ok(s.visit_id && s.target_id && s.occurred_at, `${who}: a synced closing has its visit row and time`);
        }
        assert.equal(stops[0]!.target_id, await h.targetOf("MR1_TODAY", "Yel1"));
        assert.doesNotMatch(JSON.stringify(stops), /latitude|longitude|sniper|watermark|accuracy|quality|profiling|conflict|CX_|deviation/i);
        if (mrStops === null) mrStops = stops;
        else assert.deepEqual(stops, mrStops, `${who}: same rows as the MR's own view`);
      }
    });

    it("diverted_stops after the 11:30 PM IST auto-close: no visit row, the target's close time, ROUTE_AUTO_CLOSED", async () => {
      const date = dayOf(12);
      const [plan] = await owner<{ id: string }>(
        `INSERT INTO public.route_plans
           (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, route_started_at, route_ended_at)
         VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(),
                 ($3::date + time '09:00') AT TIME ZONE 'Asia/Kolkata', ($3::date + time '23:30') AT TIME ZONE 'Asia/Kolkata')
         RETURNING id`,
        [h.uid("MR1"), h.uid("ASM1"), date, routeWeekStart(date)],
      );
      const at = async (time: string) =>
        new Date(
          Number((await owner<{ ms: string }>("SELECT (extract(epoch FROM ($1::date + $2::time) AT TIME ZONE 'Asia/Kolkata') * 1000)::bigint::text AS ms", [date, time]))[0]!.ms),
        ).toISOString();
      const stopOf = async (sequence: number, status: string, divertReason: string | null = null) =>
        (await owner<{ id: string }>(
          "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, status, added_by, divert_reason) VALUES ($1, $2, 'ASM_PLANNED', $3, $4, $5) RETURNING id",
          [plan!.id, sequence, status, h.uid("ASM1"), divertReason],
        ))[0]!.id;
      const targetOf = async (stop: string, kind: "DOCTOR" | "CHEMIST", entity: string, status: string, finishedAt: string) =>
        (await owner<{ id: string }>(
          "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, chemist_id, status, finished_at) VALUES ($1, $2::public.target_type, $3, $4, $5, $6::timestamptz) RETURNING id",
          [stop, kind, kind === "DOCTOR" ? entity : null, kind === "CHEMIST" ? entity : null, status, finishedAt],
        ))[0]!.id;

      const closeAt = await at("23:30");
      const chonTarget = await targetOf(await stopOf(1, "EOD_AUTO_DIVERT"), "CHEMIST", h.ent.Chon!, "EOD_AUTO_DIVERT", closeAt);
      const sbadTarget = await targetOf(await stopOf(2, "EOD_AUTO_DIVERT"), "DOCTOR", h.ent.Sbad!, "EOD_AUTO_DIVERT", closeAt);
      const divertStop = await stopOf(3, "MR_DIVERTED", "Doctor Unavailable");
      const divertAt = await at("11:00");
      const divertTarget = await targetOf(divertStop, "DOCTOR", h.ent.Dzero!, "MR_DIVERTED", divertAt);
      const [visit] = await owner<{ id: string }>(
        `INSERT INTO public.visits (client_uuid, mr_user_id, route_plan_id, route_plan_stop_id, route_stop_target_id, target_type, doctor_id,
                                    status, divert_reason, occurred_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 'DOCTOR', $5, 'MR_DIVERTED', 'Doctor Unavailable', $6::timestamptz) RETURNING id`,
        [h.uid("MR1"), plan!.id, divertStop, divertTarget, h.ent.Dzero, divertAt],
      );

      for (const [who, query] of [["MR1", `from=${date}&to=${date}`], ["ASM1", mr1Day(date)]] as const) {
        const body = await report(who, query);
        const eod = body.eod_detail as Json;
        assert.equal(eod.day_header.route_status, "AUTO_CLOSED", who);
        assert.deepEqual(eod.diverted_stops, [
          {
            target_id: divertTarget, visit_id: visit!.id, entity_type: "DOCTOR", entity_id: h.ent.Dzero, entity_name: "Dr. Field Dzero",
            micro_area_name: "Block 1", status: "MR_DIVERTED", reason_code: null, reason: "Doctor Unavailable", occurred_at: divertAt,
          },
          {
            target_id: chonTarget, visit_id: null, entity_type: "CHEMIST", entity_id: h.ent.Chon, entity_name: "Pharmacy Chon",
            micro_area_name: "Block 1", status: "EOD_AUTO_DIVERT", reason_code: "ROUTE_AUTO_CLOSED", reason: null, occurred_at: closeAt,
          },
          {
            target_id: sbadTarget, visit_id: null, entity_type: "DOCTOR", entity_id: h.ent.Sbad, entity_name: "Dr. Field Sbad",
            micro_area_name: "Block 1", status: "EOD_AUTO_DIVERT", reason_code: "ROUTE_AUTO_CLOSED", reason: null, occurred_at: closeAt,
          },
        ], who);
        assert.deepEqual([body.totals.mr_diverted, body.totals.eod_auto_divert], [1, 2], who);
        assert.deepEqual([eod.doctor_visits, eod.chemist_audits], [[], []], `${who}: diverts are not visits`);
      }

      const mr2 = (await report("MR2", `from=${h.today}&to=${h.today}`)).eod_detail;
      assert.deepEqual(mr2.diverted_stops, [], "a day with nothing diverted has an empty list");
      h.fails(await h.call("MR2", "GET", `/api/reports/mr-summary?mrId=${h.uid("MR1")}&from=${date}&to=${date}`), 404, "MR_NOT_FOUND");
    });

    it("ASM / RBM / Senior Manager: 3rd-person summaries, profiling_summary on V1–V9 visits, 3rd-person coaching notes", async () => {
      for (const who of ["ASM1", "RBM1", "SM"]) {
        const body = await report(who, mr1Day());
        const visits = byDoctor(body.eod_detail);
        assert.equal(visits[h.ent.Gon20!]!.core_summary, gon20ThirdPerson("MR1"), who);
        assert.equal(visits[h.ent.Gwm45!]!.core_summary, "MR1 could not meet Dr. Field Gwm45 (Doctor in surgery: Back after 4 PM).", who);
        assert.deepEqual(visits[h.ent.Gon20!]!.profiling_summary, profilingOf(1, gon20Answers()), who);
        assert.equal(visits[h.ent.Gon20!]!.profiling_summary.length, 5, who);
        assert.deepEqual(visits[h.ent.Gon50!]!.profiling_summary, profilingOf(4, gon50Answers()), who);
        assert.deepEqual(visits[h.ent.Gwm45!]!.profiling_summary, [], `${who}: Did Not Meet has no profiling`);
        assert.equal(body.eod_detail.chemist_audits[0].audit_summary.startsWith("MR1 checked shelf stock for 2 products at Pharmacy Clnk."), true, who);
        assert.equal(body.eod_detail.chemist_audits[0].audit_summary.endsWith("POB recorded: ₹5,000."), true, who);

        const notes = body.coaching_notes as Json[];
        const coreTime = notes.find((n) => n.code === "CX_CORE_TIME" && n.doctor_id === h.ent.Gon50);
        assert.ok(coreTime, `${who}: CX_CORE_TIME note`);
        assert.equal(coreTime.message, contradictionRuleOf("CX_CORE_TIME")!.message);
        assert.match(coreTime.message, /^MR spent under one minute/);
      }
    });

    it("CEO: eod_detail with profiling_summary, but never coaching_notes", async () => {
      const body = await report("CEO", mr1Day());
      assert.equal("coaching_notes" in body, false);
      const visits = byDoctor(body.eod_detail);
      assert.equal(visits[h.ent.Gon20!]!.core_summary, gon20ThirdPerson("MR1"));
      assert.deepEqual(visits[h.ent.Gon20!]!.profiling_summary, profilingOf(1, gon20Answers()));
    });

    it("multi-day and whole-team reports are unchanged: no eod_detail, no coaching_notes", async () => {
      const range = await report("ASM1", `mrId=${h.uid("MR1")}&from=${dayOf(1)}&to=${h.today}`);
      assert.equal(range.days.length, 2);
      assert.equal(range.mr.id, h.uid("MR1"));
      assert.equal(range.totals.completed, (range.days as Json[]).reduce((sum, d) => sum + d.completed, 0));
      for (const [who, query] of [
        ["ASM1", `mrId=${h.uid("MR1")}&from=${dayOf(1)}&to=${h.today}`],
        ["ASM1", `from=${h.today}&to=${h.today}`],
        ["CEO", `from=${h.today}&to=${h.today}`],
        ["MR1", `from=${dayOf(1)}&to=${h.today}`],
      ] as const) {
        const body = await report(who, query);
        assert.equal("eod_detail" in body, false, `${who} ${query}`);
        assert.equal("coaching_notes" in body, false, `${who} ${query}`);
      }
    });

    it("day_header: NOT_STARTED for an untouched route and NO_ROUTE (MR's current Areas) for a day without one", async () => {
      const mr2 = (await report("MR2", `from=${h.today}&to=${h.today}`)).eod_detail;
      assert.deepEqual(mr2.day_header, {
        date: h.today, area_names: ["Bengaluru KOR"], route_plan_id: h.route.MR2_TODAY, route_status: "NOT_STARTED",
        started_at: null, ended_at: null, eod_note: null,
      });
      assert.deepEqual(mr2.bag_rollup, { samples: [], pob: { doctor_total_inr: 0, chemist_total_inr: 0 } });
      assert.deepEqual([mr2.doctor_visits, mr2.chemist_audits], [[], []]);

      const empty = (await report("ASM1", mr1Day(dayOf(20)))).eod_detail;
      assert.deepEqual(empty.day_header, {
        date: dayOf(20), area_names: ["Bengaluru JAY"], route_plan_id: null, route_status: "NO_ROUTE", started_at: null, ended_at: null, eod_note: null,
      });
    });

    it("day_header.area_names: planned stop Areas plus a valid ad-hoc visit's Area, sorted; an invalidated ad-hoc visit adds nothing", async () => {
      const date = dayOf(14);
      const [blr] = await owner<{ city_id: string; zone_id: string }>("SELECT city_id, zone_id FROM public.areas WHERE id = $1", [h.ids.BLR_A2]);
      /** A new BLR Area held by MR2, with one ACTIVE doctor in its only Micro-Area. */
      const areaWithDoctor = async (areaCode: string, doctorName: string) => {
        const [area] = await owner<{ id: string }>(
          `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, created_by)
           VALUES ($1, $2, $3, $4, $5, 1, $6) RETURNING id`,
          [blr!.city_id, blr!.zone_id, `Bengaluru ${areaCode}`, `BLR-${areaCode}-01`, areaCode, h.uid("RBM1")],
        );
        const [micro] = await owner<{ id: string }>("INSERT INTO public.micro_areas (area_id, name, created_by) VALUES ($1, 'Block 1', $2) RETURNING id", [area!.id, h.uid("RBM1")]);
        await owner("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [area!.id, h.uid("MR2"), h.uid("ASM1")]);
        const [doctor] = await owner<{ id: string }>(
          `INSERT INTO public.doctors (full_name, facility_type, micro_area_id, latitude, longitude, pin_accuracy_meters, pin_captured_at,
                                       status, submitted_by_role, created_by, approved_by, approved_at)
           VALUES ($1, 'FRONT_DOOR', $2, 12.9716, 77.5946, 8, now(), 'ACTIVE', 'MR', $3, $4, now()) RETURNING id`,
          [doctorName, micro!.id, h.uid("MR2"), h.uid("ASM1")],
        );
        return doctor!.id;
      };
      const validDoctor = await areaWithDoctor("BSK", "Dr. Field Bsk");
      const invalidDoctor = await areaWithDoctor("RJN", "Dr. Field Rjn");

      const [plan] = await owner<{ id: string }>(
        `INSERT INTO public.route_plans (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, route_started_at)
         VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(), ($3::date + time '09:00') AT TIME ZONE 'Asia/Kolkata') RETURNING id`,
        [h.uid("MR2"), h.uid("ASM1"), date, routeWeekStart(date)],
      );
      const [planned] = await owner<{ id: string }>(
        "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by) VALUES ($1, 1, 'ASM_PLANNED', $2) RETURNING id",
        [plan!.id, h.uid("ASM1")],
      );
      await owner("INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id) VALUES ($1, 'DOCTOR', $2)", [planned!.id, h.ent.Do2]);

      const occurred = (await owner<{ t: string }>("SELECT (($1::date + time '11:00') AT TIME ZONE 'Asia/Kolkata')::text AS t", [date]))[0]!.t;
      /** An MR ad-hoc stop with a met visit; the visit is born UNAPPROVED_DEVIATION by trigger, then decided. */
      const adHocVisit = async (sequence: number, doctorId: string, decision: "APPROVED" | "INVALIDATED") => {
        const [stop] = await owner<{ id: string }>(
          `INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, status, deviation_status, added_by)
           VALUES ($1, $2, 'MR_AD_HOC', 'COMPLETED', $3, $4) RETURNING id`,
          [plan!.id, sequence, decision, h.uid("MR2")],
        );
        const [target] = await owner<{ id: string }>(
          "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, status, finished_at) VALUES ($1, 'DOCTOR', $2, 'ON_SITE', $3::timestamptz) RETURNING id",
          [stop!.id, doctorId, occurred],
        );
        const [visit] = await owner<{ id: string }>(
          `INSERT INTO public.visits (client_uuid, mr_user_id, route_plan_id, route_plan_stop_id, route_stop_target_id, target_type, doctor_id,
                                      status, met, occurred_at, sniper_latitude, sniper_longitude, sniper_accuracy_meters)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, 'DOCTOR', $5, 'ON_SITE', true, $6::timestamptz, 12.9716, 77.5946, 8) RETURNING id`,
          [h.uid("MR2"), plan!.id, stop!.id, target!.id, doctorId, occurred],
        );
        if (decision === "APPROVED") {
          await owner(
            "UPDATE public.visits SET deviation_status = 'APPROVED', counts_toward_kpi = true, approved_by = $2, approved_at = now() WHERE id = $1",
            [visit!.id, h.uid("ASM1")],
          );
        } else {
          await owner("UPDATE public.visits SET deviation_status = 'INVALIDATED', counts_toward_kpi = false, invalidated_at = now() WHERE id = $1", [visit!.id]);
        }
      };
      await adHocVisit(2, validDoctor, "APPROVED");
      await adHocVisit(3, invalidDoctor, "INVALIDATED");

      for (const [who, query] of [["MR2", `from=${date}&to=${date}`], ["ASM1", `mrId=${h.uid("MR2")}&from=${date}&to=${date}`]] as const) {
        const eod = (await report(who, query)).eod_detail as Json;
        assert.deepEqual(eod.day_header.area_names, ["Bengaluru BSK", "Bengaluru KOR"], `${who}: union of planned and ad-hoc Areas, sorted, no RJN`);
        assert.deepEqual(
          (eod.doctor_visits as Json[]).map((v) => v.doctor_id),
          [validDoctor],
          `${who}: the Areas reconcile with the visit cards; the invalidated visit is not listed`,
        );
        assert.equal(eod.day_header.route_plan_id, plan!.id);
      }
    });
  });

  describe("migration 0024: territory handover recaps", () => {
    const recaps = async (who: string | null, kind: "doctors" | "chemists", key: string, query = "") =>
      h.call(who, "GET", `/api/${kind}/${h.ent[key] ?? key}/visit-recaps${query}`);

    /** One past MET Visit 10 by MR1 at Qz5, `daysAgo` days back at 11:00 IST, on its own seeded route day. */
    const seedQz5Visit = async (daysAgo: number) => {
      const date = dayOf(daysAgo);
      const ended = daysAgo === 2 ? "18:00" : daysAgo === 3 ? "23:31" : null;
      const [plan] = await owner<{ id: string }>(
        `INSERT INTO public.route_plans
           (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, route_started_at, route_ended_at, eod_note)
         VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(),
                 CASE WHEN $5::text IS NULL THEN NULL ELSE ($3::date + time '09:00') AT TIME ZONE 'Asia/Kolkata' END,
                 CASE WHEN $5::text IS NULL THEN NULL ELSE ($3::date + $5::time) AT TIME ZONE 'Asia/Kolkata' END,
                 $6)
         RETURNING id`,
        [h.uid("MR1"), h.uid("ASM1"), date, routeWeekStart(date), ended, daysAgo === 2 ? "Covered all planned stops" : null],
      );
      const [stop] = await owner<{ id: string }>(
        "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, status, added_by) VALUES ($1, 1, 'ASM_PLANNED', 'COMPLETED', $2) RETURNING id",
        [plan!.id, h.uid("ASM1")],
      );
      const occurred = (await owner<{ t: string }>("SELECT (($1::date + time '11:00') AT TIME ZONE 'Asia/Kolkata')::text AS t", [date]))[0]!.t;
      const [target] = await owner<{ id: string }>(
        "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, status, finished_at) VALUES ($1, 'DOCTOR', $2, 'ON_SITE', $3::timestamptz) RETURNING id",
        [stop!.id, h.ent.Qz5, occurred],
      );
      await owner(
        `INSERT INTO public.visits (client_uuid, mr_user_id, route_plan_id, route_plan_stop_id, route_stop_target_id, target_type, doctor_id,
                                    status, met, occurred_at, sniper_latitude, sniper_longitude, sniper_accuracy_meters)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 'DOCTOR', $5, 'ON_SITE', true, $6::timestamptz, 12.9716, 77.5946, 8)`,
        [h.uid("MR1"), plan!.id, stop!.id, target!.id, h.ent.Qz5, occurred],
      );
      await owner(
        `INSERT INTO public.doctor_visit_logs
           (client_event_id, route_plan_id, route_target_id, doctor_id, mr_id, visit_stage, outcome, time_spent, evidence_ladder,
            products_detailed_ids, next_step_agreed, private_note, form_opened_at, form_submitted_at, form_duration_sec, created_at)
         VALUES (gen_random_uuid()::text, $1, $2, $3, $4, 10, 'MET', 'THREE_TO_FIVE_MIN', 2, jsonb_build_array($5::text), 'FOLLOW_UP_VISIT',
                 $6, $7::timestamptz - interval '2 minutes', $7::timestamptz, 120, $7::timestamptz)`,
        [plan!.id, target!.id, h.ent.Qz5, h.uid("MR1"), h.ids.P1, `History note ${daysAgo}`, occurred],
      );
    };

    before(async () => {
      for (let daysAgo = 1; daysAgo <= 9; daysAgo += 1) await seedQz5Visit(daysAgo);
    });

    it("before the handover MR4 holds no Area, so MR1's doctors and chemists are a 404", async () => {
      h.fails(await recaps("MR4", "doctors", "Gon20"), 404, "DOCTOR_NOT_FOUND");
      h.fails(await recaps("MR4", "chemists", "Clnk"), 404, "CHEMIST_NOT_FOUND");
    });

    it("day_header: COMPLETED with the MR's End Route note, AUTO_CLOSED after 23:30 IST", async () => {
      const completed = (await report("ASM1", mr1Day(dayOf(2)))).eod_detail;
      assert.equal(completed.day_header.route_status, "COMPLETED");
      assert.equal(completed.day_header.eod_note, "Covered all planned stops");
      assert.deepEqual(completed.day_header.area_names, ["Bengaluru JAY"]);
      assert.equal(completed.doctor_visits.length, 1);
      assert.deepEqual(completed.doctor_visits[0].profiling_summary, [], "Visit 10+ has no profiling");
      const autoClosed = (await report("ASM1", mr1Day(dayOf(3)))).eod_detail;
      assert.deepEqual([autoClosed.day_header.route_status, autoClosed.day_header.eod_note], ["AUTO_CLOSED", null]);
    });

    it("after the ASM swaps the Area, the new MR reads MR1's history: 3rd person, private notes, newest first, at most 8", async () => {
      const swap = h.ok(await h.call("ASM1", "POST", `/api/areas/${h.ids.BLR_A1}/mr`, { mr_id: h.uid("MR4") }), 201);
      assert.deepEqual([swap.previous_mr_id, swap.swapped], [h.uid("MR1"), true]);

      const gon20 = DoctorVisitRecapsResponseSchema.parse(h.ok(await recaps("MR4", "doctors", "Gon20")));
      assert.deepEqual({ ...gon20, recaps: undefined }, {
        doctor_id: h.ent.Gon20, doctor_name: "Dr. Field Gon20", micro_area_name: "Block 1", total_returned: 1, recaps: undefined,
      });
      assert.deepEqual(Object.keys(gon20.recaps[0]!).sort(), ["core_summary", "occurred_at", "outcome", "private_note", "visit_id"]);
      assert.deepEqual(
        { outcome: gon20.recaps[0]!.outcome, core: gon20.recaps[0]!.core_summary, note: gon20.recaps[0]!.private_note },
        { outcome: "MET", core: gon20ThirdPerson("Another MR"), note: "Prefers visits after 10 AM; ask about the nebuliser camp" },
      );

      const qz5 = DoctorVisitRecapsResponseSchema.parse(h.ok(await recaps("MR4", "doctors", "Qz5")));
      assert.equal(qz5.total_returned, 8);
      assert.deepEqual(qz5.recaps.map((r) => r.private_note), [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `History note ${n}`), "newest first, 9th dropped");
      const times = qz5.recaps.map((r) => Date.parse(r.occurred_at));
      assert.deepEqual(times, [...times].sort((a, b) => b - a));
      const three = DoctorVisitRecapsResponseSchema.parse(h.ok(await recaps("MR4", "doctors", "Qz5", "?limit=3")));
      assert.deepEqual(three.recaps.map((r) => r.private_note), ["History note 1", "History note 2", "History note 3"]);
      for (const bad of ["?limit=9", "?limit=0", "?limit=abc", "?mrId=x"]) h.fails(await recaps("MR4", "doctors", "Qz5", bad), 400, "VALIDATION_ERROR");

      const dnm = DoctorVisitRecapsResponseSchema.parse(h.ok(await recaps("MR4", "doctors", "Gwm45")));
      assert.deepEqual(
        dnm.recaps.map((r) => [r.outcome, r.core_summary, r.private_note]),
        [["DID_NOT_MEET", "Another MR could not meet Dr. Field Gwm45 (Doctor in surgery: Back after 4 PM).", null]],
      );
      const mocked = DoctorVisitRecapsResponseSchema.parse(h.ok(await recaps("MR4", "doctors", "Gwmns")));
      assert.deepEqual([mocked.total_returned, mocked.recaps], [0, []], "a mock-GPS (quarantined) visit never pollutes the handover");

      const clnk = ChemistVisitRecapsResponseSchema.parse(h.ok(await recaps("MR4", "chemists", "Clnk")));
      assert.deepEqual({ ...clnk, recaps: undefined }, {
        chemist_id: h.ent.Clnk, chemist_name: "Pharmacy Clnk", micro_area_name: "Block 1", total_returned: 1, recaps: undefined,
      });
      assert.deepEqual(Object.keys(clnk.recaps[0]!).sort(), ["audit_summary", "occurred_at", "outcome", "visit_id"]);
      assert.equal(
        clnk.recaps[0]!.audit_summary,
        "Another MR checked shelf stock for 2 products at Pharmacy Clnk. In stock: Paracetamol 650 (10 units). Out of stock: Cough Syrup. " +
          "Chemist sees Dravya prescriptions regularly from Dr. Field Dlinked. POB recorded: ₹5,000.",
        "0026: the handover recap prints the chemist POB exactly like the EOD report",
      );

      const text = JSON.stringify([gon20, qz5, dnm, mocked, clnk]);
      assert.doesNotMatch(text, FORBIDDEN);
      for (const q of [...getQuestionsForStage(1), ...getQuestionsForStage(4)]) assert.equal(text.includes(q.prompt), false, q.code);
      assert.equal(text.includes("Mock GPS visit"), false);
    });

    it("the benched MR, MRs of other Areas and a manager outside the subtree get 404; in-scope managers see who visited", async () => {
      for (const who of ["MR1", "MR2", "MR3", "ASM2"]) {
        h.fails(await recaps(who, "doctors", "Gon20"), 404, "DOCTOR_NOT_FOUND");
        h.fails(await recaps(who, "doctors", "Qz5"), 404, "DOCTOR_NOT_FOUND");
        h.fails(await recaps(who, "chemists", "Clnk"), 404, "CHEMIST_NOT_FOUND");
      }
      h.fails(await recaps("MR4", "doctors", "00000000-0000-4000-8000-000000000000"), 404, "DOCTOR_NOT_FOUND");
      h.fails(await recaps("MR4", "chemists", h.ent.Gon20!), 404, "CHEMIST_NOT_FOUND");
      assert.equal((await recaps(null, "doctors", "Gon20")).status, 401);

      for (const who of ["ASM1", "RBM1", "SM", "CEO"]) {
        const body = DoctorVisitRecapsResponseSchema.parse(h.ok(await recaps(who, "doctors", "Gon20")));
        assert.equal(body.recaps[0]!.core_summary, gon20ThirdPerson("MR1"), who);
        assert.equal(DoctorVisitRecapsResponseSchema.parse(h.ok(await recaps(who, "doctors", "Qz5"))).total_returned, 8, who);
      }
    });

    it("raw RLS still hides MR1's visits, forms and audits from MR4; the definer functions clamp and scope themselves", async () => {
      const raw = await h.as("MR4", async (c) => {
        const count = async (sql: string, params: unknown[]) => Number((await c.query<{ n: number }>(sql, params)).rows[0]!.n);
        return {
          visits: await count("SELECT count(*)::int AS n FROM public.visits WHERE doctor_id = ANY($1::uuid[]) OR chemist_id = $2", [[h.ent.Gon20, h.ent.Qz5], h.ent.Clnk]),
          logs: await count("SELECT count(*)::int AS n FROM public.doctor_visit_logs WHERE doctor_id = ANY($1::uuid[])", [[h.ent.Gon20, h.ent.Qz5, h.ent.Gwm45]]),
          audits: await count("SELECT count(*)::int AS n FROM public.chemist_visit_audits WHERE chemist_id = $1", [h.ent.Clnk]),
          shelf: await count("SELECT count(*)::int AS n FROM public.chemist_shelf_stocks", []),
          viaFunction: await count("SELECT count(*)::int AS n FROM app.get_doctor_visit_recaps($1)", [h.ent.Qz5]),
          over: await count("SELECT count(*)::int AS n FROM app.get_doctor_visit_recaps($1, 50)", [h.ent.Qz5]),
          zero: await count("SELECT count(*)::int AS n FROM app.get_doctor_visit_recaps($1, 0)", [h.ent.Qz5]),
          nullLimit: await count("SELECT count(*)::int AS n FROM app.get_doctor_visit_recaps($1, NULL)", [h.ent.Qz5]),
          chemist: await count("SELECT count(*)::int AS n FROM app.get_chemist_visit_recaps($1, 8)", [h.ent.Clnk]),
        };
      });
      assert.deepEqual(raw, { visits: 0, logs: 0, audits: 0, shelf: 0, viaFunction: 8, over: 8, zero: 1, nullLimit: 8, chemist: 1 });

      for (const who of ["MR1", "MR2", "ASM2"]) {
        const direct = await h.as(who, async (c) => ({
          doctor: (await c.query("SELECT 1 FROM app.get_doctor_visit_recaps($1, 8)", [h.ent.Qz5])).rows.length,
          chemist: (await c.query("SELECT 1 FROM app.get_chemist_visit_recaps($1, 8)", [h.ent.Clnk])).rows.length,
        }));
        assert.deepEqual(direct, { doctor: 0, chemist: 0 }, `${who}: zero rows straight from SQL too`);
      }

      const [grants] = await owner<Record<string, boolean>>(
        `SELECT has_function_privilege('public', 'app.get_doctor_visit_recaps(uuid, integer)', 'EXECUTE') AS public_doctor,
                has_function_privilege('public', 'app.get_chemist_visit_recaps(uuid, integer)', 'EXECUTE') AS public_chemist,
                has_function_privilege('app_request', 'app.get_doctor_visit_recaps(uuid, integer)', 'EXECUTE') AS request_doctor,
                has_function_privilege('app_request', 'app.get_chemist_visit_recaps(uuid, integer)', 'EXECUTE') AS request_chemist,
                has_function_privilege('app_request', 'app_private.recap_entity_visible(text, uuid, uuid)', 'EXECUTE') AS request_helper`,
      );
      assert.deepEqual(grants, { public_doctor: false, public_chemist: false, request_doctor: true, request_chemist: true, request_helper: false });

      const outputs = await owner<{ proname: string; secdef: boolean; config: string[] | null; names: string[] }>(
        `SELECT p.proname, p.prosecdef AS secdef, p.proconfig AS config, p.proargnames AS names
         FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
         WHERE n.nspname = 'app' AND p.proname IN ('get_doctor_visit_recaps', 'get_chemist_visit_recaps')`,
      );
      assert.equal(outputs.length, 2);
      for (const f of outputs) {
        assert.equal(f.secdef, true, f.proname);
        assert.ok((f.config ?? []).includes("search_path=pg_catalog, pg_temp"), f.proname);
        for (const column of f.names) assert.doesNotMatch(column, /answer|conflict|quarantin|quality|lat|lng|longitude|sniper|watermark|deviation|reliab|gps/i, `${f.proname}.${column}`);
      }
    });
  });
});
