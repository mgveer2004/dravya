import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import {
  getQuestionsForStage,
  MrProfileQuerySchema,
  MrProfileResponseSchema,
  NOT_OBSERVED_OPTION_CODE,
  QUESTION_BANK_VERSION,
  routeWeekStart,
  type JointVisitStatus,
  type Question,
} from "@dravya/shared";
import { createFieldHarness, iso, PIN, visitItem, type Harness, type Json } from "./support/field-harness.ts";

/** The 15th of the month `n` months before `date`'s month, and that month's first / last day. */
const monthsBack = (date: string, n: number) =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 - n, 15)).toISOString().slice(0, 10);
const monthEnd = (date: string) => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).toISOString().slice(0, 10);

/**
 * Over real Express HTTP + PGlite with forced RLS.
 *
 *   MR1 (ASM1), today   planned: Gon20 (POB 1500), Qz0 (no POB), Clnk (POB 5000), Gwm45 Did Not Meet;
 *                       ad hoc: Adok (POB 400, APPROVED), Adpend (POB 300, still UNAPPROVED_DEVIATION),
 *                       Adrej (POB 2500, REJECTED), Adlate (POB 650, INVALIDATED).
 *                       Territory: Sbad (doctor) and Chdnm (chemist) INACTIVE; Dpend still PENDING_APPROVAL.
 *   MR3 (ASM2)          its Joint Visit Day moved six months back: Dj1 (POB 250), Cj1 (POB 700), Cj2 (POB 1100), with
 *                       cards JOINT_VISIT x2, NO, EXPIRED, PENDING; plus a JOINT_VISIT card on a route today.
 */
describe("GET /api/mrs/:mrId/profile (HTTP + PGlite)", () => {
  let h: Harness;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const profile = async (who: string, mr: string, query = "") => {
    const body = h.ok(await h.call(who, "GET", `/api/mrs/${h.uid(mr)}/profile${query}`));
    MrProfileResponseSchema.parse(body);
    return body;
  };
  let pastDate = "";
  let pastRange = "";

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
  const chemistAudit = (at: number, pobAmountInr: number, linkedDoctorRcpa: Json[] = []): Json => ({
    linkedDoctorRcpa,
    topCompetitorBrand: "Dolo 650",
    competitorIssue: "NONE",
    shelfStocks: [{ productId: h.ids.P1, status: "IN_STOCK", shelfUnits: 10 }],
    dravyaCounterIssue: "NONE",
    pobAmountInr,
    formOpenedAt: iso(at - 100),
    formSubmittedAt: iso(at),
  });
  const syncTarget = async (who: string, targetId: string, payload: Json, at: number) => {
    const item = visitItem(targetId, payload, { occurred_at: iso(at) });
    assert.deepEqual((await h.sync(who, [item]))[0], { client_uuid: item.client_uuid, status: "ACCEPTED" });
    return item.client_uuid as string;
  };
  const adHocVisit = async (target: Json, payload: Json, at: number, decision: "APPROVED" | "REJECTED" | "INVALIDATED" | null) => {
    const created = h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/ad-hoc-stops`, { client_uuid: randomUUID(), targets: [target] }), 201);
    const visit = await syncTarget("MR1", created.targets[0].route_stop_target_id as string, payload, at);
    if (decision === "INVALIDATED") {
      await owner("UPDATE public.visits SET deviation_status = 'INVALIDATED', counts_toward_kpi = false, invalidated_at = now() WHERE client_uuid = $1", [visit]);
    } else if (decision !== null) {
      await owner(
        `UPDATE public.visits SET deviation_status = $2::public.deviation_status, counts_toward_kpi = $3::boolean, approved_by = $4, approved_at = now()
         WHERE client_uuid = $1`,
        [visit, decision, decision === "APPROVED", h.uid("ASM1")],
      );
    }
    if (decision !== null) {
      await owner(
        "UPDATE public.route_plan_stops SET deviation_status = $2::public.deviation_status WHERE id = (SELECT route_plan_stop_id FROM public.visits WHERE client_uuid = $1)",
        [visit, decision],
      );
    }
  };
  const jointCard = async (routeId: string, stopId: string, target: { doctor?: string; chemist?: string }, status: JointVisitStatus) => {
    const answered = status === "NO" || status === "JOINT_VISIT";
    const stamped = status === "JOINT_VISIT";
    await owner(
      `INSERT INTO public.joint_visit_cards
         (route_plan_id, route_plan_stop_id, mr_user_id, asm_user_id, target_type, doctor_id, chemist_id, pin_latitude, pin_longitude,
          window_started_at, window_expires_at, status, answered_at, asm_captured_at, asm_latitude, asm_longitude,
          asm_accuracy_meters, asm_distance_meters, coaching_note)
       VALUES ($1, $2, $3, $4, $5::public.target_type, $6, $7, $8::double precision, $9::double precision,
               now() - interval '60 minutes', now() - interval '30 minutes', $10::public.joint_visit_status,
               CASE WHEN $11::boolean THEN now() - interval '50 minutes' END,
               CASE WHEN $12::boolean THEN now() - interval '50 minutes' END,
               CASE WHEN $12::boolean THEN $8::double precision END, CASE WHEN $12::boolean THEN $9::double precision END,
               CASE WHEN $12::boolean THEN 5 END, CASE WHEN $12::boolean THEN 10 END,
               CASE WHEN $12::boolean THEN 'Coached the detailing sequence' END)`,
      [routeId, stopId, h.uid("MR3"), h.uid("ASM2"), target.doctor ? "DOCTOR" : "CHEMIST", target.doctor ?? null, target.chemist ?? null,
        PIN.lat, PIN.lon, status, answered, stamped],
    );
  };

  before(async () => {
    h = await createFieldHarness();

    // One more approved ad-hoc candidate in MR1's Area, left pending (UNAPPROVED_DEVIATION) by the ASM.
    const adpend = h.ok(
      await h.call("MR1", "POST", "/api/doctors", {
        micro_area_id: h.ids.BLR_A1_M1, latitude: PIN.lat, longitude: PIN.lon, pin_accuracy_meters: 8,
        full_name: "Dr. Field Adpend", clinic_name: "Adpend Clinic", facility_type: "FRONT_DOOR",
      }),
      201,
    ).doctor.id as string;
    h.ok(await h.call("ASM1", "POST", `/api/approvals/doctor/${adpend}/approve`, {}));
    h.ent.Adpend = adpend;
    await owner("UPDATE public.doctors SET is_dispensing = true WHERE id = ANY($1::uuid[])", [[h.ent.Gon20, h.ent.Adok, h.ent.Adlate, adpend, h.ent.Dj1]]);

    // MR1 today.
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
    const mr1 = async (key: string) => h.targetOf("MR1_TODAY", key);
    await syncTarget("MR1", await mr1("Gon20"), { doctorVisitExecution: doctorForm(-3000, { dispensingPobAmountInr: 1500 }) }, -3000);
    await syncTarget("MR1", await mr1("Qz0"), { doctorVisitExecution: doctorForm(-2400) }, -2400);
    await syncTarget("MR1", await mr1("Clnk"), { chemistAuditExecution: chemistAudit(-1800, 5000, [{ doctorId: h.ent.Dlinked, writesDravya: "REGULARLY" }]) }, -1800);
    await syncTarget("MR1", await mr1("Gwm45"), { status: "DID_NOT_MEET", met: false, did_not_meet_reason: "In surgery" }, -1500);
    await adHocVisit({ target_type: "DOCTOR", doctor_id: h.ent.Adok }, { doctorVisitExecution: doctorForm(-1200, { dispensingPobAmountInr: 400 }) }, -1200, "APPROVED");
    await adHocVisit({ target_type: "DOCTOR", doctor_id: adpend }, { doctorVisitExecution: doctorForm(-1000, { dispensingPobAmountInr: 300 }) }, -1000, null);
    await adHocVisit({ target_type: "CHEMIST", chemist_id: h.ent.Adrej }, { chemistAuditExecution: chemistAudit(-800, 2500) }, -800, "REJECTED");
    await adHocVisit({ target_type: "DOCTOR", doctor_id: h.ent.Adlate }, { doctorVisitExecution: doctorForm(-600, { dispensingPobAmountInr: 650 }) }, -600, "INVALIDATED");
    await owner("UPDATE public.doctors SET status = 'INACTIVE' WHERE id = $1", [h.ent.Sbad]);
    await owner("UPDATE public.chemists SET status = 'INACTIVE' WHERE id = $1", [h.ent.Chdnm]);

    // MR3: work its Joint Visit Day, then move that day six months back.
    h.ok(await h.call("MR3", "POST", `/api/routes/${h.route.MR3_TODAY}/start`, {}));
    await syncTarget("MR3", await h.targetOf("MR3_TODAY", "Dj1"), { doctorVisitExecution: doctorForm(-500, { dispensingPobAmountInr: 250 }) }, -500);
    await syncTarget("MR3", await h.targetOf("MR3_TODAY", "Cj1"), { chemistAuditExecution: chemistAudit(-400, 700) }, -400);
    await syncTarget("MR3", await h.targetOf("MR3_TODAY", "Cj2"), { chemistAuditExecution: chemistAudit(-300, 1100) }, -300);
    pastDate = monthsBack(h.today, 6);
    pastRange = `?from=${pastDate.slice(0, 8)}01&to=${monthEnd(pastDate)}`;
    await owner("UPDATE public.route_plans SET plan_date = $2::date, week_start_date = $3::date WHERE id = $1", [h.route.MR3_TODAY, pastDate, routeWeekStart(pastDate)]);

    // Deterministic cards: whatever sync derived is replaced by one card per stop pin.
    await owner("DELETE FROM public.joint_visit_cards WHERE mr_user_id = $1", [h.uid("MR3")]);
    const stops = await owner<{ id: string; doctor_id: string | null; chemist_id: string | null }>(
      `SELECT s.id, t.doctor_id, t.chemist_id FROM public.route_plan_stops AS s JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
       WHERE s.route_plan_id = $1`,
      [h.route.MR3_TODAY],
    );
    const stopOf = (entity: string) => stops.find((s) => s.doctor_id === h.ent[entity] || s.chemist_id === h.ent[entity])!.id;
    const pastRoute = h.route.MR3_TODAY!;
    await jointCard(pastRoute, stopOf("Dj1"), { doctor: h.ent.Dj1 }, "JOINT_VISIT");
    await jointCard(pastRoute, stopOf("Mg1"), { doctor: h.ent.Mg1 }, "JOINT_VISIT");
    await jointCard(pastRoute, stopOf("Cj1"), { chemist: h.ent.Cj1 }, "NO");
    await jointCard(pastRoute, stopOf("Cj2"), { chemist: h.ent.Cj2 }, "EXPIRED");
    await jointCard(pastRoute, stopOf("Dj2"), { doctor: h.ent.Dj2 }, "PENDING");

    // A stamped card on a joint route today: inside the current month, outside the historical range.
    const [todayRoute] = await owner<{ id: string }>(
      `INSERT INTO public.route_plans
         (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, is_joint_visit_day, joint_visit_asm_user_id)
       VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(), true, $2) RETURNING id`,
      [h.uid("MR3"), h.uid("ASM2"), h.today, routeWeekStart(h.today)],
    );
    const [todayStop] = await owner<{ id: string }>(
      "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by) VALUES ($1, 1, 'ASM_PLANNED', $2) RETURNING id",
      [todayRoute!.id, h.uid("ASM2")],
    );
    await jointCard(todayRoute!.id, todayStop!.id, { doctor: h.ent.Dj1 }, "JOINT_VISIT");
  });
  after(async () => {
    await h.close();
  });

  it("ASM: safe profile, current Areas, ACTIVE-only territory counts and the current IST month by default", async () => {
    const body = await profile("ASM1", "MR1");
    const [user] = await owner<{ employee_code: string; created_at: Date }>("SELECT employee_code, created_at FROM public.users WHERE id = $1", [h.uid("MR1")]);
    assert.ok(user!.employee_code);
    assert.deepEqual(body.mr, {
      id: h.uid("MR1"),
      full_name: "MR1",
      employee_code: user!.employee_code,
      email: "mr1@dravya.test",
      phone: "+919842000007",
      status: "ACTIVE",
      created_at: new Date(user!.created_at).toISOString(),
    });
    const [zone] = await owner<{ id: string }>("SELECT zone_id AS id FROM public.areas WHERE id = $1", [h.ids.BLR_A1]);
    assert.deepEqual(body.areas, [{ id: h.ids.BLR_A1, code: "BLR-JAY-01", name: "Bengaluru JAY", zone_id: zone!.id, zone_name: "ZONE 1", region_code: "BLR" }]);
    // 22 planned doctors + Adok + Adlate + Adpend, minus INACTIVE Sbad; PENDING_APPROVAL Dpend and MR2's Do2 never count.
    // Chon + Clnk + Adrej; INACTIVE Chdnm does not count.
    assert.deepEqual(body.territory_counts, { doctors_count: 24, chemists_count: 3 });
    assert.deepEqual(body.period, { from: `${h.today.slice(0, 8)}01`, to: h.today });
    assert.equal(Object.keys(body).sort().join(","), "areas,monthly,mr,period,target,territory_counts");
    assert.equal(body.target, null, "no target set yet");
    assert.equal("push_token" in body.mr || "manager_id" in body.mr, false);
  });

  it("Rule A: planned + APPROVED / pending ad-hoc count; REJECTED and INVALIDATED never do", async () => {
    const { monthly } = await profile("ASM1", "MR1");
    assert.deepEqual(monthly, {
      planned_targets: 25,
      planned_completed: 3,
      doctors_met: 4,
      chemists_met: 1,
      total_visits_met: 5,
      pob_total_inr: 1500 + 400 + 300 + 5000,
      pob_orders_count: 4,
      joint_visits_count: 0,
    });
    const excluded = await owner<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.visits WHERE mr_user_id = $1 AND deviation_status IN ('REJECTED', 'INVALIDATED') AND status = 'ON_SITE'`,
      [h.uid("MR1")],
    );
    assert.equal(excluded[0]!.n, 2, "Adrej and Adlate really are met visits in the database");
    const [pending] = await owner<{ d: string }>("SELECT deviation_status::text AS d FROM public.visits WHERE doctor_id = $1", [h.ent.Adpend]);
    assert.equal(pending!.d, "UNAPPROVED_DEVIATION");
  });

  it("POB and met counts match team-summary and eod_detail to the rupee", async () => {
    const day = `from=${h.today}&to=${h.today}`;
    const single = (await profile("ASM1", "MR1", `?${day}`)).monthly;
    const team = h.ok(await h.call("ASM1", "GET", `/api/reports/team-summary?${day}`));
    const row = (team.mrs as Json[]).find((m) => m.mr.id === h.uid("MR1"))!;
    const eod = h.ok(await h.call("ASM1", "GET", `/api/reports/mr-summary?mrId=${h.uid("MR1")}&${day}`)).eod_detail as Json;

    assert.equal(single.pob_total_inr, 7200);
    assert.deepEqual([row.pob_total_inr, row.pob_orders_count], [single.pob_total_inr, single.pob_orders_count], "team-summary");
    assert.equal(eod.bag_rollup.pob.doctor_total_inr + eod.bag_rollup.pob.chemist_total_inr, single.pob_total_inr, "EOD bag");
    assert.deepEqual([eod.day_kpis.doctors_met, eod.day_kpis.chemists_audited], [single.doctors_met, single.chemists_met], "EOD day_kpis");
    assert.equal(row.kpi.completed, single.planned_completed, "planned-only completed is team-summary's kpi.completed");
  });

  it("an arbitrary past month reports strictly that month's visits, POB and joint visits", async () => {
    const past = await profile("ASM2", "MR3", pastRange);
    assert.deepEqual(past.period, { from: `${pastDate.slice(0, 8)}01`, to: monthEnd(pastDate) });
    assert.deepEqual(past.monthly, {
      planned_targets: 7,
      planned_completed: 3,
      doctors_met: 1,
      chemists_met: 2,
      total_visits_met: 3,
      pob_total_inr: 250 + 700 + 1100,
      pob_orders_count: 3,
      joint_visits_count: 2,
    });
    const team = h.ok(await h.call("ASM2", "GET", `/api/reports/team-summary${pastRange}`));
    assert.equal((team.mrs as Json[]).find((m) => m.mr.id === h.uid("MR3"))!.pob_total_inr, 2050, "team-summary agrees for the past month");
    const eod = h.ok(await h.call("ASM2", "GET", `/api/reports/mr-summary?mrId=${h.uid("MR3")}&from=${pastDate}&to=${pastDate}`)).eod_detail as Json;
    assert.equal(eod.bag_rollup.pob.doctor_total_inr + eod.bag_rollup.pob.chemist_total_inr, 2050, "EOD bag agrees for the past day");

    const current = await profile("ASM2", "MR3");
    assert.deepEqual(current.monthly, {
      planned_targets: 0,
      planned_completed: 0,
      doctors_met: 0,
      chemists_met: 0,
      total_visits_met: 0,
      pob_total_inr: 0,
      pob_orders_count: 0,
      joint_visits_count: 1,
    });
    const mr1Past = (await profile("ASM1", "MR1", pastRange)).monthly;
    assert.deepEqual([mr1Past.total_visits_met, mr1Past.pob_total_inr, mr1Past.planned_targets], [0, 0, 0], "MR1's current month never leaks");
  });

  it("joint_visits_count: only JOINT_VISIT cards in range; RBM / SM see it, the CEO gets null", async () => {
    for (const who of ["ASM2", "RBM1", "SM"]) {
      assert.equal((await profile(who, "MR3", pastRange)).monthly.joint_visits_count, 2, who);
    }
    const ceo = await profile("CEO", "MR3", pastRange);
    assert.equal(ceo.monthly.joint_visits_count, null);
    assert.equal(ceo.monthly.pob_total_inr, 2050, "the CEO still gets the real POB and visits");
    assert.equal(ceo.mr.phone, "+919842000009");

    const asm = await profile("ASM1", "MR1");
    const ceoMr1 = await profile("CEO", "MR1");
    assert.deepEqual({ ...ceoMr1.monthly, joint_visits_count: 0 }, asm.monthly);
    assert.deepEqual([ceoMr1.areas, ceoMr1.territory_counts], [asm.areas, asm.territory_counts]);
  });

  it("RBAC + RLS: other ASM's MR and non-MR ids are 404, an MR is 403", async () => {
    h.fails(await h.call("ASM1", "GET", `/api/mrs/${h.uid("MR3")}/profile`), 404, "MR_NOT_FOUND");
    h.fails(await h.call("ASM2", "GET", `/api/mrs/${h.uid("MR1")}/profile`), 404, "MR_NOT_FOUND");
    h.fails(await h.call("ASM1", "GET", `/api/mrs/${h.uid("ASM1")}/profile`), 404, "MR_NOT_FOUND");
    h.fails(await h.call("RBM2", "GET", `/api/mrs/${h.uid("MR1")}/profile`), 404, "MR_NOT_FOUND");
    h.fails(await h.call("CEO", "GET", `/api/mrs/${randomUUID()}/profile`), 404, "MR_NOT_FOUND");
    h.fails(await h.call("MR1", "GET", `/api/mrs/${h.uid("MR1")}/profile`), 403, "FORBIDDEN");
    assert.equal((await h.call(null, "GET", `/api/mrs/${h.uid("MR1")}/profile`)).status, 401);
  });

  it("400 on a malformed id or an invalid range (reversed, > 366 days, one bound only, unknown key)", async () => {
    const mr = h.uid("MR1");
    h.fails(await h.call("ASM1", "GET", "/api/mrs/not-a-uuid/profile"), 400, "VALIDATION_ERROR");
    for (const query of [
      "from=2026-12-10&to=2026-12-01",
      "from=2025-01-01&to=2026-12-01",
      "from=2026-12-01",
      "to=2026-12-01",
      "from=2026-02-30&to=2026-03-01",
      "from=2026-12-01&to=2026-12-02&mrId=x",
    ]) {
      h.fails(await h.call("ASM1", "GET", `/api/mrs/${mr}/profile?${query}`), 400, "VALIDATION_ERROR");
    }
    assert.equal(MrProfileQuerySchema.safeParse({ from: "2025-12-01", to: "2026-12-01" }).success, true, "366 days is allowed");
  });

  it("target: the period month's row (current, next, or a read-only past month), null when unset or spanning months", async () => {
    const month = h.today.slice(0, 7);
    const nextDay = monthsBack(h.today, -1);
    const nextMonth = nextDay.slice(0, 7);
    const nextRange = `?from=${nextMonth}-01&to=${monthEnd(nextDay)}`;

    assert.equal((await profile("ASM1", "MR1")).target, null);
    h.ok(await h.call("ASM1", "PUT", "/api/asm/targets", { mrUserId: h.uid("MR1"), monthYear: month, pobTarget: 60000 }));
    const set = (await profile("ASM1", "MR1")).target;
    assert.ok(!Number.isNaN(Date.parse(set.updated_at)));
    assert.deepEqual({ ...set, updated_at: "" }, {
      month_year: month,
      pob_target: 60000,
      doctor_call_target: 0,
      chemist_call_target: 0,
      edit_count: 0,
      max_edits: 3,
      edits_remaining: 3,
      set_by_name: "ASM1",
      updated_at: "",
    });
    h.ok(await h.call("RBM1", "PUT", "/api/asm/targets", { mrUserId: h.uid("MR1"), monthYear: month, pobTarget: 65000.5, doctorCallTarget: 30 }));
    const edited = (await profile("ASM1", "MR1")).target;
    assert.deepEqual(
      [edited.pob_target, edited.doctor_call_target, edited.edit_count, edited.edits_remaining, edited.set_by_name],
      [65000.5, 30, 1, 2, "RBM1"],
    );
    assert.equal((await profile("CEO", "MR1")).target.edit_count, 1);

    // Next month: zero actuals, its own target (null until set).
    const before = await profile("ASM1", "MR1", nextRange);
    assert.equal(before.target, null);
    assert.equal(before.monthly.total_visits_met, 0);
    assert.equal(before.monthly.pob_total_inr, 0);
    h.ok(await h.call("ASM1", "PUT", "/api/asm/targets", { mrUserId: h.uid("MR1"), monthYear: nextMonth, pobTarget: 70000 }));
    const upcoming = await profile("ASM1", "MR1", nextRange);
    assert.deepEqual([upcoming.target.month_year, upcoming.target.pob_target, upcoming.target.edit_count], [nextMonth, 70000, 0]);
    assert.deepEqual(upcoming.period, { from: `${nextMonth}-01`, to: monthEnd(nextDay) });
    assert.equal(upcoming.monthly.planned_targets, 0);

    // A historical month (seeded as table owner) reads back, but is no longer writable.
    const pastMonth = pastDate.slice(0, 7);
    await owner(
      `INSERT INTO public.mr_monthly_targets (mr_user_id, month_year, pob_target, doctor_call_target, chemist_call_target, set_by_user_id, edit_count)
       VALUES ($1, $2, 3000, 12, 6, $3, 3)`,
      [h.uid("MR3"), pastMonth, h.uid("ASM2")],
    );
    const past = (await profile("ASM2", "MR3", pastRange)).target;
    assert.deepEqual(
      [past.month_year, past.pob_target, past.doctor_call_target, past.chemist_call_target, past.edit_count, past.edits_remaining, past.set_by_name],
      [pastMonth, 3000, 12, 6, 3, 0, "ASM2"],
    );
    h.fails(
      await h.call("ASM2", "PUT", "/api/asm/targets", { mrUserId: h.uid("MR3"), monthYear: pastMonth, pobTarget: 3000 }),
      400,
      "TARGET_MONTH_NOT_EDITABLE",
    );

    // A period across two months never carries a target; RLS still hides other teams' targets.
    assert.equal((await profile("ASM1", "MR1", `?from=${month}-01&to=${nextMonth}-01`)).target, null);
    h.fails(await h.call("ASM2", "GET", `/api/mrs/${h.uid("MR1")}/profile`), 404, "MR_NOT_FOUND");
  });
});
