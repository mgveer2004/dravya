import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { MrPerformanceResponseSchema, MrPlannerResponseSchema } from "@dravya/shared";
import { createFieldHarness, type Harness } from "./support/field-harness.ts";

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const shiftMonth = (monthYear: string, delta: number) =>
  new Date(Date.UTC(Number(monthYear.slice(0, 4)), Number(monthYear.slice(5, 7)) - 1 + delta, 1)).toISOString().slice(0, 7);

const FORBIDDEN_KEY = /^(reliability_r|quality_multiplier_q|is_quarantined|quarantine_reasons)$|^asm_/i;

function leakKeys(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => leakKeys(item, `${path}[${index}]`));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, child]) => {
      const here = FORBIDDEN_KEY.test(key) ? [`${path}.${key}`] : [];
      return [...here, ...leakKeys(child, `${path}.${key}`)];
    });
  }
  return [];
}

describe("MR planner and performance (HTTP + PGlite)", () => {
  let h: Harness;

  before(async () => {
    h = await createFieldHarness();
    await h.owner("UPDATE public.doctors SET category = 'A'::public.doctor_category WHERE id = $1", [h.ent.Gon20]);
    await h.owner("UPDATE public.doctors SET doctor_tier = 'A' WHERE id = $1", [h.ent.Gon50]);
    await h.owner("UPDATE public.route_plans SET route_started_at = now() WHERE id = $1", [h.route.MR1_TODAY]);

    const gon20 = await h.targetOf("MR1_TODAY", "Gon20");
    const gon50 = await h.targetOf("MR1_TODAY", "Gon50");
    const chon = await h.targetOf("MR1_TODAY", "Chon");
    const samples = JSON.stringify([
      { productId: randomUUID(), units: 4 },
      { productId: randomUUID(), units: 6 },
    ]);
    await h.owner(
      `INSERT INTO public.doctor_visit_logs (
         client_event_id, route_plan_id, route_target_id, doctor_id, mr_id,
         visit_stage, outcome, time_spent, evidence_ladder, next_step_agreed,
         samples_given, dispensing_pob_amount_inr, form_submitted_at
       ) VALUES ($1, $2, $3, $4, $5, 1, 'MET', 'ONE_TO_THREE_MIN', 2, 'FOLLOW_UP_VISIT', $6::jsonb, $7, now())`,
      [randomUUID(), h.route.MR1_TODAY, gon20, h.ent.Gon20, h.uid("MR1"), samples, 2500],
    );
    await h.owner(
      `INSERT INTO public.doctor_visit_logs (
         client_event_id, route_plan_id, route_target_id, doctor_id, mr_id,
         visit_stage, outcome, time_spent, evidence_ladder, next_step_agreed,
         dispensing_pob_amount_inr, form_submitted_at
       ) VALUES ($1, $2, $3, $4, $5, 1, 'MET', 'THREE_TO_FIVE_MIN', 3, 'FOLLOW_UP_VISIT', $6, now())`,
      [randomUUID(), h.route.MR1_TODAY, gon50, h.ent.Gon50, h.uid("MR1"), 1500],
    );
    await h.owner(
      `INSERT INTO public.chemist_visit_audits (
         client_event_id, route_plan_id, route_target_id, chemist_id, mr_id, outcome,
         top_competitor_brand, competitor_issue, dravya_counter_issue, pob_amount_inr, form_submitted_at
       ) VALUES ($1, $2, $3, $4, $5, 'MET', 'Other Brand', 'NONE', 'NONE', $6, now())`,
      [randomUUID(), h.route.MR1_TODAY, chon, h.ent.Chon, h.uid("MR1"), 4000],
    );
  });

  after(async () => {
    await h?.close();
  });

  it("does not select scoring or verification columns", () => {
    const source = readFileSync(new URL("../src/routes/mr-insights.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /reliability_r|quality_multiplier_q|is_quarantined|quarantine_reasons|\basm_/);
  });

  it("returns live actuals with a null target, then the ASM target, and keeps other teams out", async () => {
    const month = h.today.slice(0, 7);
    const [plannedDoctors] = await h.owner<{ n: number }>(
      `SELECT count(*)::int AS n
       FROM public.route_plans AS p
       JOIN public.route_plan_stops AS s ON s.route_plan_id = p.id
       JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
       WHERE p.id = $1 AND t.doctor_id IS NOT NULL`,
      [h.route.MR1_TODAY],
    );
    const [plannedChemists] = await h.owner<{ n: number }>(
      `SELECT count(*)::int AS n
       FROM public.route_plans AS p
       JOIN public.route_plan_stops AS s ON s.route_plan_id = p.id
       JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
       WHERE p.id = $1 AND t.chemist_id IS NOT NULL`,
      [h.route.MR1_TODAY],
    );
    const [area] = await h.owner<{ name: string }>("SELECT name FROM public.areas WHERE id = $1", [h.ids.BLR_A1]);

    const before = h.ok(await h.call("MR1", "GET", `/api/me/performance?period=month&month=${month}`));
    assert.equal(MrPerformanceResponseSchema.safeParse(before).success, true);
    assert.equal(before.period, "month");
    assert.equal(before.monthYear, month);
    assert.equal(before.target, null);
    assert.equal(before.metrics.doctorsMet, 2);
    assert.equal(before.metrics.chemistsMet, 1);
    assert.equal(before.metrics.doctorsPlanned, Number(plannedDoctors!.n));
    assert.equal(before.metrics.chemistsPlanned, Number(plannedChemists!.n));
    assert.equal(before.metrics.coreDoctorsMet, 2);
    assert.equal(before.metrics.coreDoctorsTotal, 2);
    assert.equal(before.metrics.totalPob, 8000);
    assert.equal(before.metrics.samplesDistributed, 10);
    assert.equal(before.metrics.activeFieldDays, 1);
    assert.equal(before.metrics.avgDoctorCallsPerDay, 2);
    assert.equal(before.territoryBreakdown.length, 1);
    assert.equal(before.territoryBreakdown[0].territoryId, h.ids.BLR_A1);
    assert.equal(before.territoryBreakdown[0].territoryName, area!.name);
    assert.equal(before.territoryBreakdown[0].doctorsMet, 2);
    assert.equal(before.territoryBreakdown[0].chemistsMet, 1);
    assert.equal(before.territoryBreakdown[0].totalPob, 8000);
    assert.equal(before.comparison.previousMonthYear, shiftMonth(month, -1));
    assert.equal(before.comparison.trend, "NO_BASELINE");
    assert.equal(before.comparison.previousPob, 0);
    assert.equal(before.comparison.previousDoctorsMet, 0);
    assert.equal(before.comparison.previousChemistsMet, 0);
    assert.equal(before.comparison.pobDeltaPercent, null);
    assert.equal(before.comparison.doctorsDeltaPercent, null);
    assert.deepEqual(leakKeys(before), []);
    assert.equal(
      MrPerformanceResponseSchema.safeParse({ ...before, is_quarantined: false }).success,
      false,
    );

    const today = h.ok(await h.call("MR1", "GET", `/api/me/performance?period=today&month=${month}`));
    assert.equal(today.period, "today");
    assert.equal(today.target, null);
    assert.equal(today.metrics.doctorsMet, 2);
    assert.equal(today.metrics.totalPob, 8000);
    assert.equal(today.comparison.trend, "NO_BASELINE");
    assert.equal(today.comparison.previousMonthYear, shiftMonth(month, -1));
    assert.deepEqual(leakKeys(today), []);

    h.fails(
      await h.call("ASM2", "PUT", "/api/asm/targets", {
        mrUserId: h.uid("MR1"),
        monthYear: month,
        pobTarget: 1,
        doctorCallTarget: 1,
        chemistCallTarget: 1,
      }),
      403,
      "FORBIDDEN",
    );
    h.fails(
      await h.call("MR1", "PUT", "/api/asm/targets", {
        mrUserId: h.uid("MR1"),
        monthYear: month,
        pobTarget: 1,
        doctorCallTarget: 1,
        chemistCallTarget: 1,
      }),
      403,
      "FORBIDDEN",
    );
    h.fails(
      await h.call("ASM1", "PUT", "/api/asm/targets", {
        mrUserId: h.uid("MR3"),
        monthYear: month,
        pobTarget: 9,
        doctorCallTarget: 9,
        chemistCallTarget: 9,
      }),
      403,
      "FORBIDDEN",
    );
    const [untouched] = await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.mr_monthly_targets");
    assert.equal(untouched!.n, 0);

    const saved = h.ok(
      await h.call("ASM1", "PUT", "/api/asm/targets", {
        mrUserId: h.uid("MR1"),
        monthYear: month,
        pobTarget: 100000,
        doctorCallTarget: 80,
        chemistCallTarget: 40,
      }),
    );
    assert.equal(saved.target.mrUserId, h.uid("MR1"));
    assert.equal(saved.target.monthYear, month);
    assert.equal(saved.target.pobTarget, 100000);
    assert.equal(saved.target.doctorCallTarget, 80);
    assert.equal(saved.target.chemistCallTarget, 40);
    assert.equal(saved.target.setByName, "ASM1");
    assert.equal(saved.target.editCount, 0);

    h.fails(
      await h.call("ASM1", "PUT", "/api/asm/targets", {
        mrUserId: h.uid("MR1"),
        monthYear: month,
        pobTarget: 1,
        doctorCallTarget: 1,
        chemistCallTarget: 1,
        setByUserId: h.uid("CEO"),
      }),
      400,
      "VALIDATION_ERROR",
    );

    const updated = h.ok(
      await h.call("ASM1", "PUT", "/api/asm/targets", {
        mrUserId: h.uid("MR1"),
        monthYear: month,
        pobTarget: 125000.5,
        doctorCallTarget: 90,
        chemistCallTarget: 45,
      }),
    );
    assert.equal(updated.target.pobTarget, 125000.5);
    assert.equal(updated.target.setByName, "ASM1");
    assert.equal(updated.target.editCount, 1);

    const after = h.ok(await h.call("MR1", "GET", `/api/me/performance?period=month&month=${month}`));
    assert.equal(MrPerformanceResponseSchema.safeParse(after).success, true);
    assert.equal(after.target.pobTarget, 125000.5);
    assert.equal(after.target.doctorCallTarget, 90);
    assert.equal(after.target.chemistCallTarget, 45);
    assert.equal(after.target.setByName, "ASM1");
    assert.equal("editCount" in after.target, false, "MR payload stays parseable by installed apps with a strict target schema");
    assert.equal(after.metrics.doctorsMet, 2);
    assert.equal(after.metrics.totalPob, 8000);
    assert.equal(after.metrics.samplesDistributed, 10);
    assert.deepEqual(leakKeys(after), []);

    const [rows] = await h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.mr_monthly_targets WHERE mr_user_id = $1", [h.uid("MR1")]);
    assert.equal(rows!.n, 1);
    h.fails(await h.call("ASM1", "GET", `/api/me/performance?period=month&month=${month}`), 403, "FORBIDDEN");
  });

  it("targets: POB-only create / edit, free no-op saves, a shared 3-edit cap, and only the current or next IST month", async () => {
    const month = h.today.slice(0, 7);
    const next = shiftMonth(month, 1);
    const put = (who: string, body: Record<string, unknown>) => h.call(who, "PUT", "/api/asm/targets", body);
    const stored = async (mr: string, monthYear: string) =>
      (await h.owner<{ pob: number; doc: number; chem: number; edits: number; setter: string }>(
        `SELECT pob_target::float8 AS pob, doctor_call_target AS doc, chemist_call_target AS chem, edit_count AS edits, set_by_user_id AS setter
         FROM public.mr_monthly_targets WHERE mr_user_id = $1 AND month_year = $2`,
        [h.uid(mr), monthYear],
      ))[0];

    // POB-only create: call targets default to 0, the row starts at editCount 0.
    const created = h.ok(await put("ASM1", { mrUserId: h.uid("MR2"), monthYear: month, pobTarget: 50000 }));
    assert.deepEqual(created.target, {
      mrUserId: h.uid("MR2"),
      monthYear: month,
      pobTarget: 50000,
      doctorCallTarget: 0,
      chemistCallTarget: 0,
      setByName: "ASM1",
      editCount: 0,
    });

    // Identical values (also sub-paisa noise and explicit zeros) never spend an edit.
    for (const body of [
      { pobTarget: 50000 },
      { pobTarget: 50000.004 },
      { pobTarget: 50000, doctorCallTarget: 0, chemistCallTarget: 0 },
    ]) {
      const same = h.ok(await put("ASM1", { mrUserId: h.uid("MR2"), monthYear: month, ...body }));
      assert.equal(same.target.editCount, 0, JSON.stringify(body));
      assert.equal(same.target.pobTarget, 50000);
    }
    assert.equal((await stored("MR2", month))!.edits, 0);

    // Next month: full create, then a POB-only edit keeps the stored call targets.
    h.ok(await put("ASM1", { mrUserId: h.uid("MR2"), monthYear: next, pobTarget: 75000, doctorCallTarget: 40, chemistCallTarget: 20 }));
    const edit1 = h.ok(await put("ASM1", { mrUserId: h.uid("MR2"), monthYear: next, pobTarget: 80000 }));
    assert.deepEqual(
      [edit1.target.pobTarget, edit1.target.doctorCallTarget, edit1.target.chemistCallTarget, edit1.target.editCount],
      [80000, 40, 20, 1],
    );
    const edit2 = h.ok(await put("ASM1", { mrUserId: h.uid("MR2"), monthYear: next, pobTarget: 80000, doctorCallTarget: 45 }));
    assert.deepEqual([edit2.target.doctorCallTarget, edit2.target.chemistCallTarget, edit2.target.editCount], [45, 20, 2]);
    const edit3 = h.ok(await put("RBM1", { mrUserId: h.uid("MR2"), monthYear: next, pobTarget: 90000 }));
    assert.deepEqual([edit3.target.pobTarget, edit3.target.setByName, edit3.target.editCount], [90000, "RBM1", 3]);

    // At the cap: an identical save is still a free 200; any change by any manager is 409.
    const capNoop = h.ok(await put("ASM1", { mrUserId: h.uid("MR2"), monthYear: next, pobTarget: 90000, doctorCallTarget: 45 }));
    assert.deepEqual([capNoop.target.editCount, capNoop.target.setByName], [3, "RBM1"]);
    const limit = h.fails(await put("ASM1", { mrUserId: h.uid("MR2"), monthYear: next, pobTarget: 95000 }), 409, "TARGET_EDIT_LIMIT_REACHED");
    assert.equal(limit.details.message, "Monthly target can only be edited up to 3 times.");
    h.fails(await put("CEO", { mrUserId: h.uid("MR2"), monthYear: next, pobTarget: 90000, chemistCallTarget: 21 }), 409, "TARGET_EDIT_LIMIT_REACHED");
    assert.deepEqual(await stored("MR2", next), { pob: 90000, doc: 45, chem: 20, edits: 3, setter: h.uid("RBM1") });

    // Concurrent edits can never pass the cap.
    h.ok(await put("ASM1", { mrUserId: h.uid("MR4"), monthYear: month, pobTarget: 1000 }));
    const racers = await Promise.all(
      ["ASM1", "RBM1", "SM", "CEO", "ASM1"].map((who, i) => put(who, { mrUserId: h.uid("MR4"), monthYear: month, pobTarget: 2000 + i })),
    );
    const won = racers.filter((r) => r.status === 200).map((r) => r.body.target.editCount).sort();
    assert.deepEqual(won, [1, 2, 3]);
    const lost = racers.filter((r) => r.status !== 200);
    assert.equal(lost.length, 2);
    for (const r of lost) h.fails(r, 409, "TARGET_EDIT_LIMIT_REACHED");
    assert.equal((await stored("MR4", month))!.edits, 3);

    // Month window.
    for (const monthYear of [shiftMonth(month, -1), shiftMonth(month, 2), shiftMonth(month, -12)]) {
      const refused = h.fails(await put("ASM1", { mrUserId: h.uid("MR2"), monthYear, pobTarget: 1 }), 400, "TARGET_MONTH_NOT_EDITABLE");
      assert.equal(refused.details.message, "Targets can only be set or edited for the current or next month.");
      assert.equal(await stored("MR2", monthYear), undefined);
    }

    // RBAC + RLS unchanged; clients still cannot name protected columns.
    h.fails(await put("ASM2", { mrUserId: h.uid("MR2"), monthYear: next, pobTarget: 1 }), 403, "FORBIDDEN");
    h.fails(await put("ASM1", { mrUserId: h.uid("MR3"), monthYear: next, pobTarget: 1 }), 403, "FORBIDDEN");
    h.fails(await put("MR2", { mrUserId: h.uid("MR2"), monthYear: next, pobTarget: 1 }), 403, "FORBIDDEN");
    h.fails(await put("ASM1", { mrUserId: h.uid("MR2"), monthYear: month, pobTarget: 1, editCount: 0 }), 400, "VALIDATION_ERROR");
    h.fails(await put("ASM1", { mrUserId: h.uid("MR2"), monthYear: month, pobTarget: 1, doctorCallTarget: -1 }), 400, "VALIDATION_ERROR");
    assert.equal(await stored("MR3", next), undefined);
  });

  it("app_request cannot INSERT edit_count and the database caps it at 3", async () => {
    const month = h.today.slice(0, 7);
    await h.dbRejects(
      h.as("ASM1", (c) =>
        c.query(
          `INSERT INTO public.mr_monthly_targets (mr_user_id, month_year, pob_target, set_by_user_id, edit_count)
           VALUES ($1, $2, 1, $3, 0)`,
          [h.uid("MR2"), shiftMonth(month, 1), h.uid("ASM1")],
        ),
      ),
      "42501",
      /permission denied/,
    );
    await h.dbRejects(
      h.as("ASM1", (c) =>
        c.query("UPDATE public.mr_monthly_targets SET edit_count = 4, set_by_user_id = $3 WHERE mr_user_id = $1 AND month_year = $2", [
          h.uid("MR2"),
          month,
          h.uid("ASM1"),
        ]),
      ),
      "23514",
      /mr_monthly_targets_edit_count_check/,
    );
    await h.dbRejects(
      h.as("ASM1", (c) => c.query("DELETE FROM public.mr_monthly_targets WHERE mr_user_id = $1", [h.uid("MR2")])),
      "42501",
      /permission denied/,
    );
    const [privileges] = await h.owner<{ upd: boolean; ins: boolean; policies: number }>(
      `SELECT has_column_privilege('app_request', 'public.mr_monthly_targets', 'edit_count', 'UPDATE') AS upd,
              has_column_privilege('app_request', 'public.mr_monthly_targets', 'edit_count', 'INSERT') AS ins,
              (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = 'mr_monthly_targets') AS policies`,
    );
    assert.deepEqual(privileges, { upd: true, ins: false, policies: 4 });
  });

  it("returns the MR's assigned routes with previews and the joint-visit flag", async () => {
    const mine = h.ok(await h.call("MR1", "GET", `/api/me/planner?from=${h.today}&to=${h.today}`));
    assert.equal(MrPlannerResponseSchema.safeParse(mine).success, true);
    assert.equal(mine.routes.length, 1);
    const route = mine.routes[0];
    assert.equal(route.date, h.today);
    assert.equal(route.routeId, h.route.MR1_TODAY);
    assert.equal(route.territoryId, h.ids.BLR_A1);
    assert.equal(route.status, "IN_PROGRESS");
    assert.equal(route.isJointVisitDay, false);
    assert.equal(route.coreDoctorCount, 2);
    assert.ok(route.doctorCount > route.coreDoctorCount);
    assert.ok(route.chemistCount >= 1);
    const gon20 = route.doctors.find((doctor: { name: string }) => doctor.name.includes("Gon20"));
    const gon50 = route.doctors.find((doctor: { name: string }) => doctor.name.includes("Gon50"));
    const other = route.doctors.find((doctor: { name: string }) => doctor.name.includes("Qz0"));
    assert.equal(gon20?.isCore, true);
    assert.equal(gon20?.tier, "A");
    assert.equal(gon20?.clinicName?.includes("Gon20"), true);
    assert.equal(gon50?.isCore, true);
    assert.equal(gon50?.tier, "A");
    assert.equal(other?.isCore, false);
    const shop = route.chemists.find((chemist: { shopName: string }) => chemist.shopName.includes("Chon"));
    assert.equal(shop?.shopName, "Pharmacy Chon");
    assert.ok(!mine.routes.some((item: { routeId: string }) => item.routeId === h.route.MR2_TODAY));
    assert.deepEqual(leakKeys(mine), []);

    const joint = h.ok(await h.call("MR3", "GET", `/api/me/planner?from=${h.today}&to=${h.today}`));
    assert.equal(joint.routes.length, 1);
    assert.equal(joint.routes[0].isJointVisitDay, true);
    assert.equal(joint.routes[0].status, "ASSIGNED");
    assert.ok(joint.routes[0].doctors.some((doctor: { name: string }) => doctor.name.includes("Dj1")));
    assert.ok(joint.routes[0].chemists.some((chemist: { shopName: string }) => chemist.shopName.includes("Cj1")));

    const future = addDays(h.today, 10);
    const empty = h.ok(await h.call("MR1", "GET", `/api/me/planner?from=${future}&to=${future}`));
    assert.deepEqual(empty.routes, []);

    h.fails(await h.call("MR1", "GET", `/api/me/planner?from=${h.today}&to=${addDays(h.today, 62)}`), 400, "VALIDATION_ERROR");
    h.ok(await h.call("MR1", "GET", `/api/me/planner?from=${h.today}&to=${addDays(h.today, 61)}`));
    h.fails(await h.call("ASM1", "GET", `/api/me/planner?from=${h.today}&to=${h.today}`), 403, "FORBIDDEN");
  });

  it("returns six-month history with previous-month comparison and rejects months outside that window", async () => {
    const month = h.today.slice(0, 7);
    const prior = shiftMonth(month, -1);
    const downMonth = shiftMonth(month, -1);
    const downBaseline = shiftMonth(month, -2);
    const flatMonth = shiftMonth(month, -3);
    const flatBaseline = shiftMonth(month, -4);
    const openMonth = shiftMonth(month, -5);
    const gon20 = await h.targetOf("MR1_TODAY", "Gon20");
    const chon = await h.targetOf("MR1_TODAY", "Chon");
    const atNoon = (day: string) => `${day} 12:00:00`;
    const metDoctor = (day: string, pob: number) =>
      h.owner(
        `INSERT INTO public.doctor_visit_logs (
           client_event_id, route_plan_id, route_target_id, doctor_id, mr_id,
           visit_stage, outcome, time_spent, evidence_ladder, next_step_agreed,
           dispensing_pob_amount_inr, form_submitted_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           1, 'MET', 'ONE_TO_THREE_MIN', 2, 'FOLLOW_UP_VISIT',
           $6, ($7::timestamp AT TIME ZONE 'Asia/Kolkata')
         )`,
        [randomUUID(), h.route.MR1_TODAY, gon20, h.ent.Gon20, h.uid("MR1"), pob, atNoon(day)],
      );
    const metChemist = (day: string, pob: number) =>
      h.owner(
        `INSERT INTO public.chemist_visit_audits (
           client_event_id, route_plan_id, route_target_id, chemist_id, mr_id, outcome,
           top_competitor_brand, competitor_issue, dravya_counter_issue, pob_amount_inr, form_submitted_at
         ) VALUES ($1, $2, $3, $4, $5, 'MET', 'Other Brand', 'NONE', 'NONE', $6, ($7::timestamp AT TIME ZONE 'Asia/Kolkata'))`,
        [randomUUID(), h.route.MR1_TODAY, chon, h.ent.Chon, h.uid("MR1"), pob, atNoon(day)],
      );

    const otherDay = h.today.slice(8) === "01" ? "02" : "01";
    await metDoctor(`${month}-${otherDay}`, 2000);
    await metDoctor(`${prior}-15`, 4000);
    await metDoctor(`${downBaseline}-15`, 8000);
    await metChemist(`${downBaseline}-15`, 0);
    await metDoctor(`${flatMonth}-15`, 2500);
    await metDoctor(`${flatBaseline}-15`, 2500);
    await metDoctor(`${openMonth}-10`, 1200);

    const up = h.ok(await h.call("MR1", "GET", `/api/me/performance?period=month&month=${month}`));
    const upParsed = MrPerformanceResponseSchema.safeParse(up);
    assert.equal(upParsed.success, true, upParsed.success ? "" : upParsed.error.message);
    assert.equal(up.metrics.totalPob, 10000);
    assert.equal(up.metrics.doctorsMet, 3);
    assert.equal(up.comparison.previousMonthYear, prior);
    assert.equal(up.comparison.previousPob, 4000);
    assert.equal(up.comparison.previousDoctorsMet, 1);
    assert.equal(up.comparison.previousChemistsMet, 0);
    assert.equal(up.comparison.pobDeltaPercent, 150);
    assert.equal(up.comparison.doctorsDeltaPercent, 200);
    assert.equal(up.comparison.trend, "UP");
    assert.deepEqual(leakKeys(up), []);

    const today = h.ok(await h.call("MR1", "GET", `/api/me/performance?period=today&month=${month}`));
    assert.equal(today.metrics.totalPob, 8000);
    assert.equal(today.metrics.doctorsMet, 2);
    assert.equal(today.comparison.previousMonthYear, prior);
    assert.equal(today.comparison.previousPob, 4000);
    assert.equal(today.comparison.pobDeltaPercent, 150);
    assert.equal(today.comparison.trend, "UP");

    const down = h.ok(await h.call("MR1", "GET", `/api/me/performance?period=month&month=${downMonth}`));
    assert.equal(down.metrics.totalPob, 4000);
    assert.equal(down.metrics.doctorsMet, 1);
    assert.equal(down.comparison.previousMonthYear, downBaseline);
    assert.equal(down.comparison.previousPob, 8000);
    assert.equal(down.comparison.previousDoctorsMet, 1);
    assert.equal(down.comparison.previousChemistsMet, 1);
    assert.equal(down.comparison.pobDeltaPercent, -50);
    assert.equal(down.comparison.doctorsDeltaPercent, 0);
    assert.equal(down.comparison.trend, "DOWN");
    assert.deepEqual(leakKeys(down), []);

    const flat = h.ok(await h.call("MR1", "GET", `/api/me/performance?period=month&month=${flatMonth}`));
    assert.equal(flat.metrics.totalPob, 2500);
    assert.equal(flat.comparison.previousPob, 2500);
    assert.equal(flat.comparison.pobDeltaPercent, 0);
    assert.equal(flat.comparison.doctorsDeltaPercent, 0);
    assert.equal(flat.comparison.trend, "FLAT");

    const open = h.ok(await h.call("MR1", "GET", `/api/me/performance?period=month&month=${openMonth}`));
    assert.equal(open.metrics.totalPob, 1200);
    assert.equal(open.metrics.doctorsMet, 1);
    assert.equal(open.comparison.previousMonthYear, shiftMonth(month, -6));
    assert.equal(open.comparison.previousPob, 0);
    assert.equal(open.comparison.previousDoctorsMet, 0);
    assert.equal(open.comparison.previousChemistsMet, 0);
    assert.equal(open.comparison.pobDeltaPercent, null);
    assert.equal(open.comparison.doctorsDeltaPercent, null);
    assert.equal(open.comparison.trend, "NO_BASELINE");

    const hidden = h.ok(await h.call("MR2", "GET", `/api/me/performance?period=month&month=${month}`));
    assert.equal(hidden.metrics.totalPob, 0);
    assert.equal(hidden.comparison.previousPob, 0);
    assert.equal(hidden.comparison.trend, "NO_BASELINE");

    h.fails(await h.call("MR1", "GET", `/api/me/performance?period=month&month=${shiftMonth(month, -6)}`), 400, "MONTH_OUT_OF_RANGE");
    h.fails(await h.call("MR1", "GET", `/api/me/performance?period=month&month=${shiftMonth(month, -7)}`), 400, "MONTH_OUT_OF_RANGE");
    h.fails(await h.call("MR1", "GET", `/api/me/performance?period=month&month=${shiftMonth(month, 1)}`), 400, "MONTH_OUT_OF_RANGE");
    h.fails(await h.call("MR1", "GET", `/api/me/performance?period=today&month=${shiftMonth(month, 1)}`), 400, "MONTH_OUT_OF_RANGE");
  });

  it("counts an active field day only for a logged doctor visit or chemist audit, never for Start Route alone", async () => {
    const month = h.today.slice(0, 7);
    const metricsOf = async (period: "month" | "today") =>
      h.ok(await h.call("MR2", "GET", `/api/me/performance?period=${period}&month=${month}`)).metrics;

    await h.owner("UPDATE public.route_plans SET route_started_at = now() WHERE id = $1", [h.route.MR2_TODAY]);
    for (const period of ["month", "today"] as const) {
      const started = await metricsOf(period);
      assert.equal(started.activeFieldDays, 0, `${period}: a started route with zero visits is not a field day`);
      assert.equal(started.avgDoctorCallsPerDay, 0, `${period}: zero field days never divides`);
    }

    await h.owner(
      `INSERT INTO public.doctor_visit_logs (
         client_event_id, route_plan_id, route_target_id, doctor_id, mr_id,
         visit_stage, outcome, did_not_meet_reason_code, form_submitted_at
       ) VALUES ($1, $2, $3, $4, $5, 1, 'NOT_AVAILABLE', 'DOCTOR_IN_SURGERY', now())`,
      [randomUUID(), h.route.MR2_TODAY, await h.targetOf("MR2_TODAY", "Do2"), h.ent.Do2, h.uid("MR2")],
    );
    for (const period of ["month", "today"] as const) {
      const doctorDay = await metricsOf(period);
      assert.equal(doctorDay.activeFieldDays, 1, `${period}: a Did Not Meet doctor visit counts`);
      assert.equal(doctorDay.doctorsMet, 0);
      assert.equal(doctorDay.avgDoctorCallsPerDay, 0);
    }

    const otherDay = h.today.slice(8) === "01" ? "02" : "01";
    await h.owner(
      `INSERT INTO public.chemist_visit_audits (
         client_event_id, route_plan_id, chemist_id, mr_id, outcome, did_not_meet_reason_code, form_submitted_at
       ) VALUES ($1, $2, $3, $4, 'DID_NOT_MEET', 'SHOP_CLOSED', ($5::timestamp AT TIME ZONE 'Asia/Kolkata'))`,
      [randomUUID(), h.route.MR2_TODAY, h.ent.Chon, h.uid("MR2"), `${month}-${otherDay} 12:00:00`],
    );
    const chemistDay = await metricsOf("month");
    assert.equal(chemistDay.activeFieldDays, 2, "a day with only a chemist audit counts too");
    assert.equal(chemistDay.chemistsMet, 0);
    assert.equal((await metricsOf("today")).activeFieldDays, 1);
  });
});
