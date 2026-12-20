import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import {
  EodChemistAuditSchema,
  EodDoctorVisitSchema,
  getQuestionsForStage,
  NOT_OBSERVED_OPTION_CODE,
  QUESTION_BANK_VERSION,
  routeWeekStart,
  TeamSummaryQuerySchema,
  TeamSummaryResponseSchema,
  type Question,
} from "@dravya/shared";
import { createFieldHarness, iso, pingItem, visitItem, type Harness, type Json } from "./support/field-harness.ts";

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const zeroKpi = {
  planned: 0,
  completed: 0,
  did_not_meet: 0,
  mr_diverted: 0,
  left_without_submit: 0,
  eod_auto_divert: 0,
  still_planned: 0,
  ad_hoc_approved: 0,
  ad_hoc_pending: 0,
  ad_hoc_rejected: 0,
  unanswered_warnings: 0,
};
const zeroChemists = { new_chemists: 0, existing_chemists: 0, converted_in_period: 0 };
const ID_A = "00000000-0000-4000-8000-00000000000a";
const ID_B = "00000000-0000-4000-8000-00000000000b";

/** A team-summary body exactly as a server before Step 5.1C sent it. */
const legacyBody = () => ({
  from: "2026-12-01",
  to: "2026-12-20",
  totals: { kpi: { ...zeroKpi }, chemists: { ...zeroChemists } },
  asms: [{ asm: { id: ID_A, full_name: "ASM", employee_code: null }, mr_count: 1, kpi: { ...zeroKpi }, chemists: { ...zeroChemists } }],
  mrs: [{ mr: { id: ID_B, full_name: "MR", employee_code: "MR-1" }, asm_id: ID_A, assigned_area_count: 1, kpi: { ...zeroKpi }, chemists: { ...zeroChemists } }],
  next_cursor: null,
});
const mixPob = { doctors_met: 2, chemists_met: 1, pob_total_inr: 6500, pob_orders_count: 2 };

describe("TeamSummaryResponseSchema: additive fields and forward-compatible parsing", () => {
  it("accepts a legacy body without the new fields, and one carrying them", () => {
    assert.ok(TeamSummaryResponseSchema.safeParse(legacyBody()).success);
    const body = legacyBody();
    const parsed = TeamSummaryResponseSchema.parse({
      ...body,
      totals: { ...body.totals, ...mixPob },
      asms: body.asms.map((a) => ({ ...a, ...mixPob })),
      mrs: body.mrs.map((m) => ({ ...m, ...mixPob, last_active_at: "2026-12-20T05:30:00.000Z" })),
    });
    assert.equal(parsed.totals.pob_total_inr, 6500);
    assert.equal(parsed.asms[0]!.doctors_met, 2);
    assert.equal(parsed.mrs[0]!.last_active_at, "2026-12-20T05:30:00.000Z");
    assert.ok(TeamSummaryResponseSchema.safeParse({ ...body, mrs: body.mrs.map((m) => ({ ...m, last_active_at: null })) }).success);
  });

  it("strips unknown keys a future server adds (top level, totals, rows, people, chemists) instead of throwing", () => {
    const body = legacyBody();
    const future = {
      ...body,
      server_build: "9.9.9",
      totals: { ...body.totals, future_total: 1, chemists: { ...zeroChemists, future_chemist_stat: 3 } },
      asms: body.asms.map((a) => ({ ...a, future_asm_stat: 2, asm: { ...a.asm, avatar_url: "x" } })),
      mrs: body.mrs.map((m) => ({ ...m, future_mr_stat: 4, mr: { ...m.mr, avatar_url: "x" } })),
    };
    const parsed = TeamSummaryResponseSchema.parse(future) as Json;
    assert.equal("server_build" in parsed, false);
    assert.equal("future_total" in parsed.totals, false);
    assert.equal("future_chemist_stat" in parsed.totals.chemists, false);
    assert.equal("future_asm_stat" in parsed.asms[0], false);
    assert.equal("avatar_url" in parsed.mrs[0].mr, false);
  });

  it("still validates the new fields' types, and keeps `kpi` keys (the CSV column contract) strict", () => {
    const body = legacyBody();
    const withMr = (extra: Json) => ({ ...body, mrs: body.mrs.map((m) => ({ ...m, ...extra })) });
    for (const bad of [{ pob_total_inr: -1 }, { pob_total_inr: 12.5 }, { doctors_met: "3" }, { pob_orders_count: -2 }, { last_active_at: "yesterday" }]) {
      assert.equal(TeamSummaryResponseSchema.safeParse(withMr(bad)).success, false, JSON.stringify(bad));
    }
    assert.equal(TeamSummaryResponseSchema.safeParse({ ...body, totals: { ...body.totals, kpi: { ...zeroKpi, pob: 1 } } }).success, false);
  });

  it("request query input stays strict: unknown keys (e.g. ?include=) are rejected", () => {
    assert.equal(TeamSummaryQuerySchema.safeParse({ include: "pob" }).success, false);
    assert.equal(TeamSummaryQuerySchema.safeParse({ from: "2026-12-01", to: "2026-12-20" }).success, true);
  });
});

describe("EOD visit cards: optional is_ad_hoc / deviation_status and forward-compatible parsing", () => {
  const card = { visit_id: ID_A, outcome: "MET", visit_status: "ON_SITE", occurred_at: "2026-12-20T05:30:00.000Z" };
  const doctorCard = { ...card, visit_log_id: null, doctor_id: ID_B, doctor_name: "Dr. A", micro_area_name: null, core_summary: "Met.", private_note: null };
  const chemistCard = { ...card, audit_id: null, chemist_id: ID_B, chemist_name: "Pharmacy A", micro_area_name: null, audit_summary: "Audited." };

  it("parses legacy cards without the new fields, and cards carrying them", () => {
    for (const [schema, legacy] of [[EodDoctorVisitSchema, doctorCard], [EodChemistAuditSchema, chemistCard]] as const) {
      assert.ok(schema.safeParse(legacy).success);
      const parsed = schema.parse({ ...legacy, is_ad_hoc: true, deviation_status: "REJECTED" });
      assert.deepEqual([parsed.is_ad_hoc, parsed.deviation_status], [true, "REJECTED"]);
      assert.equal(schema.parse({ ...legacy, is_ad_hoc: false, deviation_status: null }).deviation_status, null);
      assert.equal(schema.safeParse({ ...legacy, deviation_status: "PENDING" }).success, false, "only the database enum values");
    }
  });

  it("strips an unknown future key instead of throwing", () => {
    for (const [schema, legacy] of [[EodDoctorVisitSchema, doctorCard], [EodChemistAuditSchema, chemistCard]] as const) {
      const parsed = schema.parse({ ...legacy, future_card_stat: 7 }) as Json;
      assert.equal("future_card_stat" in parsed, false);
    }
  });
});

/**
 * Over real Express HTTP + PGlite with forced RLS. Today, MR1 (ASM1) meets Gon20 (POB 1500), Qz0 (no POB), Clnk
 * (POB 5000) and Chon (POB 900, then INVALIDATED), and misses Gwm45; ad hoc, MR1 also meets Adok (POB 400, APPROVED)
 * and Adrej (POB 2500, REJECTED). MR3 (ASM2) meets Cj1 (POB 700). MR2 never starts; MR4's only activity is a route
 * ten days ago.
 */
describe("GET /api/reports/team-summary: met mix, POB and last_active_at (HTTP + PGlite)", () => {
  let h: Harness;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const today = () => `from=${h.today}&to=${h.today}`;
  const summary = async (who: string, query: string) => {
    const body = h.ok(await h.call(who, "GET", `/api/reports/team-summary?${query}`));
    TeamSummaryResponseSchema.parse(body);
    return body;
  };
  const mrRow = (body: Json, name: string) => (body.mrs as Json[]).find((m) => m.mr.full_name === name)!;
  const asmRow = (body: Json, name: string) => (body.asms as Json[]).find((a) => a.asm.full_name === name)!;
  const pobOf = (row: Json) => ({ pob_total_inr: row.pob_total_inr, pob_orders_count: row.pob_orders_count });
  const wholeScope = (body: Json) => ({ totals: body.totals, asms: body.asms });

  let mr1PingAt = "";
  let mr4EndedAt = "";

  const plainOptions = (q: Question) =>
    q.options.filter((o) => o.code !== NOT_OBSERVED_OPTION_CODE && o.code !== "OTHER" && !o.allowsOtherText && !o.capturesWhatsapp);
  const doctorForm = (at: number, over: Json = {}): Json => ({
    questionBankVersion: QUESTION_BANK_VERSION,
    visitStage: 1,
    timeSpent: "THREE_TO_FIVE_MIN",
    evidenceLadder: 2,
    productsDetailedIds: [h.ids.P1],
    samplesGiven: [],
    nextStepAgreed: "FOLLOW_UP_VISIT",
    answers: getQuestionsForStage(1).map((q) => ({ questionCode: q.code, optionCode: plainOptions(q)[0]!.code, sourceTag: "SAW_MYSELF" })),
    formOpenedAt: iso(at - 100),
    formSubmittedAt: iso(at),
    ...over,
  });
  const chemistAudit = (at: number, over: Json = {}): Json => ({
    linkedDoctorRcpa: [],
    topCompetitorBrand: "Dolo 650",
    competitorIssue: "NONE",
    shelfStocks: [{ productId: h.ids.P1, status: "IN_STOCK", shelfUnits: 10 }],
    dravyaCounterIssue: "NONE",
    formOpenedAt: iso(at - 100),
    formSubmittedAt: iso(at),
    ...over,
  });
  const syncVisit = async (who: string, routeKey: string, key: string, payload: Json, at: number) => {
    const item = visitItem(await h.targetOf(routeKey, key), payload, { occurred_at: iso(at) });
    assert.deepEqual((await h.sync(who, [item]))[0], { client_uuid: item.client_uuid, status: "ACCEPTED" });
    return item.client_uuid as string;
  };

  before(async () => {
    h = await createFieldHarness();
    await owner("UPDATE public.doctors SET is_dispensing = true WHERE id = ANY($1::uuid[])", [[h.ent.Gon20, h.ent.Adok]]);
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
    h.ok(await h.call("MR3", "POST", `/api/routes/${h.route.MR3_TODAY}/start`, {}));

    await syncVisit("MR1", "MR1_TODAY", "Gon20", { doctorVisitExecution: doctorForm(-3000, { dispensingPobAmountInr: 1500 }) }, -3000);
    await syncVisit("MR1", "MR1_TODAY", "Qz0", { doctorVisitExecution: doctorForm(-2400) }, -2400);
    await syncVisit(
      "MR1",
      "MR1_TODAY",
      "Clnk",
      { chemistAuditExecution: chemistAudit(-1800, { linkedDoctorRcpa: [{ doctorId: h.ent.Dlinked, writesDravya: "REGULARLY" }], pobAmountInr: 5000 }) },
      -1800,
    );
    const chonVisit = await syncVisit("MR1", "MR1_TODAY", "Chon", { chemistAuditExecution: chemistAudit(-1200, { pobAmountInr: 900 }) }, -1200);
    await syncVisit("MR1", "MR1_TODAY", "Gwm45", { status: "DID_NOT_MEET", met: false, did_not_meet_reason: "In surgery" }, -900);
    await syncVisit("MR3", "MR3_TODAY", "Cj1", { chemistAuditExecution: chemistAudit(-600, { pobAmountInr: 700 }) }, -600);
    await owner("UPDATE public.visits SET deviation_status = 'INVALIDATED', counts_toward_kpi = false, invalidated_at = now() WHERE client_uuid = $1", [chonVisit]);

    // Ad-hoc stops, decided like POST /api/visits/:id/ad-hoc-decision (whose 21:30 IST window may already be closed today).
    const adHocVisit = async (target: Json, payload: Json, at: number, decision: "APPROVED" | "REJECTED") => {
      const created = h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/ad-hoc-stops`, { client_uuid: randomUUID(), targets: [target] }), 201);
      const item = visitItem(created.targets[0].route_stop_target_id as string, payload, { occurred_at: iso(at) });
      assert.deepEqual((await h.sync("MR1", [item]))[0], { client_uuid: item.client_uuid, status: "ACCEPTED" });
      await owner(
        `UPDATE public.visits SET deviation_status = $2::public.deviation_status, counts_toward_kpi = $3::boolean, approved_by = $4, approved_at = now()
         WHERE client_uuid = $1`,
        [item.client_uuid, decision, decision === "APPROVED", h.uid("ASM1")],
      );
      await owner(
        "UPDATE public.route_plan_stops SET deviation_status = $2::public.deviation_status, updated_at = now() WHERE id = (SELECT route_plan_stop_id FROM public.visits WHERE client_uuid = $1)",
        [item.client_uuid, decision],
      );
    };
    await adHocVisit({ target_type: "DOCTOR", doctor_id: h.ent.Adok }, { doctorVisitExecution: doctorForm(-500, { dispensingPobAmountInr: 400 }) }, -500, "APPROVED");
    await adHocVisit({ target_type: "CHEMIST", chemist_id: h.ent.Adrej }, { chemistAuditExecution: chemistAudit(-400, { pobAmountInr: 2500 }) }, -400, "REJECTED");

    // MR1's newest ping is newer than its route start; the older one in the same batch never wins.
    const pings = [pingItem(120), pingItem(60)];
    mr1PingAt = new Date(pings[0]!.occurred_at as string).toISOString();
    for (const result of await h.sync("MR1", pings)) assert.equal(result.status, "ACCEPTED");

    // MR4: a worked route ten days ago, far outside any range queried below.
    const past = addDays(h.today, -10);
    const [plan] = await owner<{ route_ended_at: Date }>(
      `INSERT INTO public.route_plans
         (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, route_started_at, route_ended_at)
       VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(),
               ($3::date + time '09:00') AT TIME ZONE 'Asia/Kolkata', ($3::date + time '18:00') AT TIME ZONE 'Asia/Kolkata')
       RETURNING route_ended_at`,
      [h.uid("MR4"), h.uid("ASM1"), past, routeWeekStart(past)],
    );
    mr4EndedAt = new Date(plan!.route_ended_at).toISOString();
  });
  after(async () => {
    await h.close();
  });

  it("doctors_met + chemists_met === kpi.completed for every MR row, ASM row and the totals", async () => {
    const body = await summary("CEO", today());
    for (const row of [...(body.mrs as Json[]), ...(body.asms as Json[]), body.totals]) {
      assert.equal(row.doctors_met + row.chemists_met, row.kpi.completed, JSON.stringify(row.kpi));
    }
    assert.deepEqual([mrRow(body, "MR1").doctors_met, mrRow(body, "MR1").chemists_met], [2, 2], "Gon20 + Qz0; Clnk + Chon");
    assert.deepEqual([mrRow(body, "MR3").doctors_met, mrRow(body, "MR3").chemists_met], [0, 1]);
    assert.deepEqual([mrRow(body, "MR2").doctors_met, mrRow(body, "MR2").chemists_met], [0, 0]);
    assert.deepEqual([body.totals.doctors_met, body.totals.chemists_met, body.totals.kpi.completed], [2, 3, 5]);
    for (const key of ["doctors_met", "chemists_met", "pob_total_inr", "pob_orders_count"]) assert.equal(key in body.totals.kpi, false, key);
  });

  it("POB sums the latest met doctor log + chemist audit, skips INVALIDATED and no-POB visits, and matches eod_detail to the rupee", async () => {
    const [invalid] = await owner<{ n: number }>(
      `SELECT a.pob_amount_inr AS n FROM public.chemist_visit_audits AS a JOIN public.visits AS v ON v.route_stop_target_id = a.route_target_id
       WHERE v.chemist_id = $1 AND v.deviation_status = 'INVALIDATED'`,
      [h.ent.Chon],
    );
    assert.equal(Number(invalid!.n), 900, "the invalidated visit really carries POB in the database");

    const body = await summary("CEO", today());
    assert.deepEqual(pobOf(mrRow(body, "MR1")), { pob_total_inr: 6900, pob_orders_count: 3 }, "Gon20 + Clnk + APPROVED ad-hoc Adok");
    assert.deepEqual(pobOf(mrRow(body, "MR3")), { pob_total_inr: 700, pob_orders_count: 1 });
    assert.deepEqual(pobOf(mrRow(body, "MR2")), { pob_total_inr: 0, pob_orders_count: 0 });
    assert.deepEqual(pobOf(asmRow(body, "ASM1")), { pob_total_inr: 6900, pob_orders_count: 3 });
    assert.deepEqual(pobOf(asmRow(body, "ASM2")), { pob_total_inr: 700, pob_orders_count: 1 });
    assert.deepEqual(pobOf(body.totals), { pob_total_inr: 7600, pob_orders_count: 4 });

    for (const [who, mr] of [["ASM1", "MR1"], ["ASM2", "MR3"], ["ASM1", "MR2"]] as const) {
      const eod = h.ok(await h.call(who, "GET", `/api/reports/mr-summary?mrId=${h.uid(mr)}&${today()}`)).eod_detail as Json;
      const eodInr = eod.bag_rollup.pob.doctor_total_inr + eod.bag_rollup.pob.chemist_total_inr;
      assert.equal(mrRow(await summary(who, today()), mr).pob_total_inr, eodInr, `${mr}: Home POB == EOD bag`);
    }
  });

  it("REJECTED ad-hoc POB is excluded from team-summary and the EOD bag; APPROVED ad-hoc and planned POB still count", async () => {
    const [rejected] = await owner<{ n: number }>(
      `SELECT a.pob_amount_inr AS n FROM public.chemist_visit_audits AS a JOIN public.visits AS v ON v.route_stop_target_id = a.route_target_id
       WHERE v.chemist_id = $1 AND v.deviation_status = 'REJECTED' AND v.status = 'ON_SITE'`,
      [h.ent.Adrej],
    );
    assert.equal(Number(rejected!.n), 2500, "the rejected ad-hoc visit really carries POB in the database");

    const body = await summary("CEO", today());
    const without = { pob_total_inr: 6900, pob_orders_count: 3 };
    assert.deepEqual(pobOf(mrRow(body, "MR1")), without, "MR row: no ₹2,500 from Adrej");
    assert.deepEqual(pobOf(asmRow(body, "ASM1")), without, "ASM rollup: no ₹2,500 from Adrej");
    assert.deepEqual(pobOf(body.totals), { pob_total_inr: 7600, pob_orders_count: 4 }, "team totals: no ₹2,500 from Adrej");

    const eod = h.ok(await h.call("ASM1", "GET", `/api/reports/mr-summary?mrId=${h.uid("MR1")}&${today()}`)).eod_detail as Json;
    assert.deepEqual(eod.bag_rollup.pob, { doctor_total_inr: 1500 + 400, chemist_total_inr: 5000 }, "EOD bag: planned + APPROVED ad-hoc, no REJECTED");
    const rejectedCard = (eod.chemist_audits as Json[]).find((a) => a.chemist_id === h.ent.Adrej);
    assert.equal(rejectedCard?.outcome, "MET", "the REJECTED ad-hoc visit stays on the EOD timeline");
    assert.ok((eod.doctor_visits as Json[]).some((v) => v.doctor_id === h.ent.Adok), "the APPROVED ad-hoc visit is listed");
  });

  it("eod_detail cards carry is_ad_hoc / deviation_status, and day_kpis follow Rule A (REJECTED ad-hoc listed, not counted)", async () => {
    const eod = h.ok(await h.call("ASM1", "GET", `/api/reports/mr-summary?mrId=${h.uid("MR1")}&${today()}`)).eod_detail as Json;
    const flags = (cards: Json[], key: string) =>
      Object.fromEntries(cards.map((c) => [c[key], { is_ad_hoc: c.is_ad_hoc, deviation_status: c.deviation_status }]));
    assert.deepEqual(flags(eod.doctor_visits, "doctor_id"), {
      [h.ent.Gon20!]: { is_ad_hoc: false, deviation_status: null },
      [h.ent.Qz0!]: { is_ad_hoc: false, deviation_status: null },
      [h.ent.Gwm45!]: { is_ad_hoc: false, deviation_status: null },
      [h.ent.Adok!]: { is_ad_hoc: true, deviation_status: "APPROVED" },
    });
    assert.deepEqual(flags(eod.chemist_audits, "chemist_id"), {
      [h.ent.Clnk!]: { is_ad_hoc: false, deviation_status: null },
      [h.ent.Adrej!]: { is_ad_hoc: true, deviation_status: "REJECTED" },
    });
    assert.deepEqual(eod.day_kpis, { doctors_met: 3, doctors_did_not_meet: 1, chemists_audited: 1, chemists_did_not_meet: 0 }, "Gon20 + Qz0 + Adok; Clnk only");

    const mine = h.ok(await h.call("MR1", "GET", `/api/reports/mr-summary?${today()}`)).eod_detail as Json;
    assert.deepEqual(mine.day_kpis, eod.day_kpis, "the MR's own EOD counts the same way");
    assert.equal((mine.chemist_audits as Json[]).find((a) => a.chemist_id === h.ent.Adrej)?.deviation_status, "REJECTED");
  });

  it("limit=1 pages keep totals and ASM rows whole-scope (POB, met mix and KPIs across every MR)", async () => {
    const whole = wholeScope(await summary("CEO", today()));
    const names: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const body: Json = await summary("CEO", `${today()}&limit=1${cursor ? `&cursor=${cursor}` : ""}`);
      assert.equal(body.mrs.length, 1);
      assert.deepEqual(wholeScope(body), whole, `page ${pages + 1}`);
      names.push(body.mrs[0].mr.full_name);
      cursor = body.next_cursor;
      pages += 1;
      assert.ok(pages <= 4);
    } while (cursor);
    assert.deepEqual(names, ["MR1", "MR2", "MR3", "MR4"]);

    // The mobile MTD call: month start .. today, one MR row, team-wide totals.
    const mtd = await summary("ASM1", `from=${h.today.slice(0, 8)}01&to=${h.today}&limit=1`);
    assert.equal(mtd.mrs.length, 1);
    assert.deepEqual(pobOf(mtd.totals), { pob_total_inr: 6900, pob_orders_count: 3 });
    assert.deepEqual([mtd.totals.doctors_met, mtd.totals.chemists_met], [2, 2]);
  });

  it("last_active_at: newest of latest ping vs. latest route start / end on any day; null when never active", async () => {
    const [mr3Route] = await owner<{ route_started_at: Date }>("SELECT route_started_at FROM public.route_plans WHERE id = $1", [h.route.MR3_TODAY]);
    const expected = {
      MR1: mr1PingAt,
      MR2: null,
      MR3: new Date(mr3Route!.route_started_at).toISOString(),
      MR4: mr4EndedAt,
    };
    for (const [who, query] of [["CEO", today()], ["CEO", "from=2020-01-01&to=2020-01-02"], ["RBM1", today()]] as const) {
      const body = await summary(who, query);
      for (const [mr, at] of Object.entries(expected)) assert.equal(mrRow(body, mr).last_active_at, at, `${who} ${query} ${mr}`);
      assert.equal("last_active_at" in body.totals, false);
      assert.equal("last_active_at" in body.asms[0], false);
    }
    const mr1RouteStart = (await owner<{ t: Date }>("SELECT route_started_at AS t FROM public.route_plans WHERE id = $1", [h.route.MR1_TODAY]))[0]!.t;
    assert.ok(Date.parse(mr1PingAt) > new Date(mr1RouteStart).getTime(), "MR1's ping is the newer signal");
  });

  it("a range with no activity reports zero POB / met mix while the KPI shape is unchanged", async () => {
    const body = await summary("CEO", "from=2020-01-01&to=2020-01-02");
    assert.deepEqual(
      { ...pobOf(body.totals), doctors_met: body.totals.doctors_met, chemists_met: body.totals.chemists_met },
      { pob_total_inr: 0, pob_orders_count: 0, doctors_met: 0, chemists_met: 0 },
    );
    assert.deepEqual(body.totals.kpi, zeroKpi);
  });
});
