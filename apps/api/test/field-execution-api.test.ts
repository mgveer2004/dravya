import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { routeWeekStart } from "@dravya/shared";
import { bootCheck } from "../src/db/boot-check.ts";
import {
  answersFor,
  closingItem,
  createFieldHarness,
  iso,
  MG_PIN,
  northOf,
  PIN,
  pingItem,
  sniperFix,
  visitItem,
  watermarkFix,
  type Harness,
  type Json,
} from "./support/field-harness.ts";

const DAY_MS = 86_400_000;
const EOD_NOTE = "Covered the planned clinics; two doctors were away.";
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * Step 3D Part 4 (1/2): migration 0011 guards and every REST / sync endpoint of field execution, over real Express
 * HTTP against an in-memory PGlite database with forced RLS (see support/field-harness.ts). Nothing here can reach
 * Supabase. One scenario runs top to bottom, so each test builds on the state left by the previous one.
 */
describe("field execution: migration 0011 guards, sync batch, ad-hoc, joint visits, End Route (HTTP + PGlite)", () => {
  let h: Harness;
  const adHocTargets: Record<string, string> = {};
  let gon20Item: Json;
  const call: Harness["call"] = (...args) => h.call(...args);
  const ok = (...args: Parameters<Harness["ok"]>) => h.ok(...args);
  const fails = (...args: Parameters<Harness["fails"]>) => h.fails(...args);
  const as: Harness["as"] = (who, fn) => h.as(who, fn);
  const sync: Harness["sync"] = (who, items) => h.sync(who, items);
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const targetOf: Harness["targetOf"] = (routeKey, entityKey) => h.targetOf(routeKey, entityKey);

  const num = async (text: string, params: unknown[] = []) => Number((await owner<{ n: string | number }>(text, params))[0]!.n);
  const accepted = (r: Json) => assert.equal(r.status, "ACCEPTED", JSON.stringify(r));
  const rejected = (r: Json, code: string, retryable = false) => {
    assert.equal(r.status, "REJECTED", JSON.stringify(r));
    assert.equal(r.error_code, code, JSON.stringify(r));
    assert.equal(r.retryable, retryable, JSON.stringify(r));
  };

  const visitOf = async (clientUuid: string) => (await owner("SELECT * FROM public.visits WHERE client_uuid = $1", [clientUuid]))[0];
  const visitCount = (clientUuid: string) => num("SELECT count(*) AS n FROM public.visits WHERE client_uuid = $1", [clientUuid]);
  const docCount = (key: string) => num("SELECT total_visit_count AS n FROM public.doctors WHERE id = $1", [h.ent[key]]);
  const chemCount = (key: string) => num("SELECT total_visit_count AS n FROM public.chemists WHERE id = $1", [h.ent[key]]);
  const targetStatus = async (routeKey: string, key: string) =>
    (await owner<{ s: string }>("SELECT status::text AS s FROM public.route_stop_targets WHERE id = $1", [await targetOf(routeKey, key)]))[0]!.s;
  const alertCount = (type: string, mr: string) =>
    num("SELECT count(*) AS n FROM public.field_alerts WHERE alert_type = $1::public.field_alert_type AND subject_user_id = $2", [type, h.uid(mr)]);
  const stockRows = (clientUuid: string) =>
    owner<{ product_id: string; quantity: number }>(
      `SELECT sc.product_id, sc.quantity FROM public.visit_stock_checks AS sc
       JOIN public.visits AS v ON v.id = sc.visit_id WHERE v.client_uuid = $1 ORDER BY sc.quantity`,
      [clientUuid],
    );
  const listVisits = async (who: string, query: string) => ok(await call(who, "GET", `/api/visits?${query}`)).items as Json[];

  const snap = (metersNorth: number, accuracy: number, capturedOffset = -30): Json => ({
    latitude: northOf(PIN.lat, metersNorth),
    longitude: PIN.lon,
    accuracy_meters: accuracy,
    captured_at: iso(capturedOffset),
  });
  const jointItem = (cardId: string, payload: Json): Json => ({
    client_uuid: randomUUID(),
    event_type: "JOINT_VISIT_ANSWER",
    occurred_at: iso(0),
    payload: { joint_visit_card_id: cardId, ...payload },
  });
  const cardsOf = (routeKey: string) =>
    owner("SELECT * FROM public.joint_visit_cards WHERE route_plan_id = $1 ORDER BY created_at, id", [h.route[routeKey]]);
  const cardFor = async (key: string) => {
    const rows = await owner("SELECT * FROM public.joint_visit_cards WHERE doctor_id = $1 OR chemist_id = $1", [h.ent[key]]);
    assert.equal(rows.length, 1, `${key} must have exactly one card`);
    return rows[0]!;
  };

  const setPlanDate = (routeKey: string, date: string) =>
    owner("UPDATE public.route_plans SET plan_date = $2::date, week_start_date = $3::date WHERE id = $1", [h.route[routeKey], date, routeWeekStart(date)]);

  before(async () => {
    h = await createFieldHarness();
  });
  after(async () => {
    await h.close();
  });

  /* ------------------------------------------------------------------------ */
  /* 1. Migration 0011 database guards and triggers                           */
  /* ------------------------------------------------------------------------ */

  describe("migration 0011", () => {
    it("applies cleanly on top of 0000-0010 and the boot check + 0011 audit assertions hold", async () => {
      await bootCheck({ db: h.database.db });

      const [guards] = await owner<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_trigger
         WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
           'visits_derive_deviation', 'visits_increment_visit_count', 'visits_guard',
           'location_pings_append_only', 'location_pings_stamp', 'location_pings_maintain_latest',
           'field_alerts_stamp', 'consent_records_stamp', 'joint_visit_cards_guard', 'visits_reject_invalidates_form')`,
      );
      assert.equal(guards!.n, 10);

      const functions = await owner<{ proname: string; secdef: boolean; config: string[] | null; public_exec: boolean }>(
        `SELECT p.proname, p.prosecdef AS secdef, p.proconfig AS config, has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
         FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
         WHERE n.nspname = 'app_private' AND p.proname IN (
           'visits_guard', 'location_pings_stamp', 'location_pings_maintain_latest', 'stamp_device_event',
           'joint_visit_cards_guard', 'visits_reject_invalidates_form')`,
      );
      assert.equal(functions.length, 6);
      for (const f of functions) {
        assert.equal(f.public_exec, false, f.proname);
        assert.ok((f.config ?? []).some((c) => c.startsWith("search_path=")), f.proname);
        assert.equal(f.secdef, ["location_pings_maintain_latest", "visits_reject_invalidates_form"].includes(f.proname), f.proname);
      }

      const [privs] = await owner<Record<string, boolean>>(
        `SELECT has_table_privilege('app_request', 'public.location_pings', 'UPDATE')
                  OR has_column_privilege('app_request', 'public.location_pings', 'is_latest', 'UPDATE') AS ping_update,
                has_column_privilege('app_request', 'public.doctors', 'total_visit_count', 'UPDATE')
                  OR has_column_privilege('app_request', 'public.chemists', 'total_visit_count', 'UPDATE') AS count_update,
                NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'location_pings' AND policyname = 'pings_mr_latest_flip') AS flip_policy_absent,
                has_table_privilege('app_request', 'public.products', 'INSERT') AS products_write,
                has_table_privilege('app_request', 'public.visit_stock_checks', 'UPDATE')
                  OR has_table_privilege('app_request', 'public.visit_stock_checks', 'DELETE') AS stock_mutate,
                has_column_privilege('app_request', 'public.chemists', 'converted_to_existing_at', 'UPDATE') AS stamp_write`,
      );
      assert.deepEqual(privs, { ping_update: false, count_update: false, flip_policy_absent: true, products_write: false, stock_mutate: false, stamp_write: false });

      const forced = await owner<{ relname: string }>(
        "SELECT relname FROM pg_class WHERE oid IN ('public.products'::regclass, 'public.visit_stock_checks'::regclass) AND NOT (relrowsecurity AND relforcerowsecurity)",
      );
      assert.deepEqual(forced, []);
    });

    it("blocks a visit before Start Route with ROUTE_NOT_STARTED (sync and raw SQL)", async () => {
      const [result] = await sync("MR2", [visitItem(await targetOf("MR2_TODAY", "Do2"))]);
      rejected(result!, "ROUTE_NOT_STARTED");

      const [stop] = await owner<{ id: string }>("SELECT id FROM public.route_plan_stops WHERE route_plan_id = $1", [h.route.MR2_TODAY]);
      const do2Target = await targetOf("MR2_TODAY", "Do2");
      await h.dbRejects(
        as("MR2", (c) =>
          c.query(
            `INSERT INTO public.visits (client_uuid, mr_user_id, route_plan_id, route_plan_stop_id, route_stop_target_id, target_type, doctor_id,
                                        status, met, occurred_at, sniper_latitude, sniper_longitude, sniper_accuracy_meters, sniper_distance_meters)
             VALUES ($1, $2, $3, $4, $5, 'DOCTOR', $6, 'ON_SITE', true, now(), $7, $8, 10, 0)`,
            [randomUUID(), h.uid("MR2"), h.route.MR2_TODAY, stop!.id, do2Target, h.ent.Do2, PIN.lat, PIN.lon],
          ),
        ),
        "42501",
        "ROUTE_NOT_STARTED",
      );
      assert.equal(await num("SELECT count(*) AS n FROM public.visits WHERE mr_user_id = $1", [h.uid("MR2")]), 0);
      assert.equal(await docCount("Do2"), 0);

      // End Route and an ad-hoc stop need a started route too.
      fails(await call("MR2", "POST", `/api/routes/${h.route.MR2_TODAY}/end`, { eod_note: EOD_NOTE }), 409, "ROUTE_NOT_STARTED");
      fails(
        await call("MR2", "POST", `/api/routes/${h.route.MR2_TODAY}/ad-hoc-stops`, { client_uuid: randomUUID(), targets: [{ target_type: "DOCTOR", doctor_id: h.ent.Do2 }] }),
        409,
        "ROUTE_NOT_STARTED",
      );
    });

    it("keeps only the newest occurred_at per MR as is_latest, ignores older out-of-order pings and blocks MR UPDATE", async () => {
      const A = pingItem(-600);
      const B = pingItem(-300);
      const C = pingItem(-900); // arrives last but happened first
      const results = await sync("MR1", [A, B, C]);
      results.forEach(accepted);

      const latestOf = async (mr: string) => owner<{ client_uuid: string }>("SELECT client_uuid FROM public.location_pings WHERE mr_user_id = $1 AND is_latest", [h.uid(mr)]);
      assert.deepEqual(await latestOf("MR1"), [{ client_uuid: B.client_uuid }]);
      assert.equal(await num("SELECT count(*) AS n FROM public.location_pings WHERE mr_user_id = $1", [h.uid("MR1")]), 3);

      // Server stamps: sync_lag_seconds = now - occurred_at, recorded_at is the server clock.
      const [rowA] = await owner<{ sync_lag_seconds: number; recorded_at: Date; occurred_at: Date }>(
        "SELECT sync_lag_seconds, recorded_at, occurred_at FROM public.location_pings WHERE client_uuid = $1",
        [A.client_uuid],
      );
      assert.ok(rowA!.sync_lag_seconds >= 599 && rowA!.sync_lag_seconds <= 640, String(rowA!.sync_lag_seconds));
      assert.ok(rowA!.recorded_at.getTime() > rowA!.occurred_at.getTime());

      // A replay is idempotent and moves nothing.
      accepted((await sync("MR1", [B]))[0]!);
      assert.deepEqual(await latestOf("MR1"), [{ client_uuid: B.client_uuid }]);
      assert.equal(await num("SELECT count(*) AS n FROM public.location_pings WHERE mr_user_id = $1", [h.uid("MR1")]), 3);

      // A newer ping takes over; an older heartbeat afterwards does not.
      const D = pingItem(-100);
      accepted((await sync("MR1", [D]))[0]!);
      assert.deepEqual(await latestOf("MR1"), [{ client_uuid: D.client_uuid }]);
      accepted((await sync("MR1", [pingItem(-200, {}, "LOCATION_HEARTBEAT")]))[0]!);
      assert.deepEqual(await latestOf("MR1"), [{ client_uuid: D.client_uuid }]);

      // Each MR has its own latest ping.
      accepted((await sync("MR2", [pingItem(-50)]))[0]!);
      assert.equal((await latestOf("MR2")).length, 1);
      assert.equal((await latestOf("MR1")).length, 1);

      // The device can neither set is_latest / recorded_at (strict payload) nor post a future ping nor an ASM ping.
      rejected((await sync("MR1", [pingItem(-5, { is_latest: true })]))[0]!, "VALIDATION_FAILED");
      rejected((await sync("MR1", [{ ...pingItem(-5), recorded_at: iso(0) }]))[0]!, "VALIDATION_FAILED");
      rejected((await sync("MR1", [pingItem(900)]))[0]!, "OCCURRED_AT_IN_FUTURE");
      rejected((await sync("ASM1", [pingItem(-5)]))[0]!, "FORBIDDEN");

      // The MR holds no UPDATE / DELETE on location_pings at all (the definer trigger is the only writer).
      const [any] = await owner<{ id: string }>("SELECT id FROM public.location_pings WHERE mr_user_id = $1 AND NOT is_latest LIMIT 1", [h.uid("MR1")]);
      await h.dbRejects(as("MR1", (c) => c.query("UPDATE public.location_pings SET is_latest = true WHERE id = $1", [any!.id])), "42501", /permission denied/);
      await h.dbRejects(as("MR1", (c) => c.query("UPDATE public.location_pings SET latitude = 1 WHERE id = $1", [any!.id])), "42501", /permission denied/);
      await h.dbRejects(as("MR1", (c) => c.query("DELETE FROM public.location_pings WHERE id = $1", [any!.id])), "42501", /permission denied/);
      assert.deepEqual(await latestOf("MR1"), [{ client_uuid: D.client_uuid }]);
    });

    it("Start Route is MR-only and idempotent; ROUTE_LIFECYCLE_LOCKED stops clearing or rewriting the stamps", async () => {
      fails(await call("ASM1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}), 403, "FORBIDDEN");
      fails(await call("MR2", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}), 404, "ROUTE_NOT_FOUND");
      await call(null, "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}).then((r) => assert.equal(r.status, 401));

      ok(await call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
      ok(await call("MR3", "POST", `/api/routes/${h.route.MR3_TODAY}/start`, {}));
      const [first] = await owner<{ route_started_at: Date; navigation_started_at: Date }>(
        "SELECT route_started_at, navigation_started_at FROM public.route_plans WHERE id = $1",
        [h.route.MR1_TODAY],
      );
      assert.ok(first!.route_started_at && first!.navigation_started_at);
      ok(await call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
      const [second] = await owner<{ route_started_at: Date }>("SELECT route_started_at FROM public.route_plans WHERE id = $1", [h.route.MR1_TODAY]);
      assert.equal(second!.route_started_at.getTime(), first!.route_started_at.getTime());

      // The frozen forms exist for every planned target and none for an ad-hoc stop yet.
      assert.equal(await num("SELECT count(*) AS n FROM public.questionnaire_instances WHERE mr_user_id = $1", [h.uid("MR1")]), 25);

      // MR4 has no stops: start, end, then try to tamper with both stamps as the MR.
      ok(await call("MR4", "POST", `/api/routes/${h.route.MR4_TODAY}/start`, {}));
      for (const sql of [
        "UPDATE public.route_plans SET route_started_at = NULL WHERE id = $1",
        "UPDATE public.route_plans SET route_started_at = now() - interval '1 hour' WHERE id = $1",
        "UPDATE public.route_plans SET navigation_started_at = NULL WHERE id = $1",
      ]) {
        await h.dbRejects(as("MR4", (c) => c.query(sql, [h.route.MR4_TODAY])), "42501", "ROUTE_LIFECYCLE_LOCKED");
      }
      const ended = ok(await call("MR4", "POST", `/api/routes/${h.route.MR4_TODAY}/end`, { eod_note: EOD_NOTE }));
      assert.equal(ended.summary.total_targets, 0);
      for (const sql of [
        "UPDATE public.route_plans SET route_ended_at = NULL WHERE id = $1",
        "UPDATE public.route_plans SET route_ended_at = now() WHERE id = $1",
      ]) {
        await h.dbRejects(as("MR4", (c) => c.query(sql, [h.route.MR4_TODAY])), "42501", "ROUTE_LIFECYCLE_LOCKED");
      }
      const again = ok(await call("MR4", "POST", `/api/routes/${h.route.MR4_TODAY}/end`, { eod_note: EOD_NOTE }));
      assert.equal(again.route_ended_at, ended.route_ended_at);
    });

    it("rejects ad-hoc targets that are PENDING_APPROVAL, out of area or already on today's route", async () => {
      const route = h.route.MR1_TODAY;
      const adHoc = (targets: Json[], clientUuid = randomUUID()) => call("MR1", "POST", `/api/routes/${route}/ad-hoc-stops`, { client_uuid: clientUuid, targets });
      const stopCount = () => num("SELECT count(*) AS n FROM public.route_plan_stops WHERE route_plan_id = $1", [route]);
      const before = await stopCount();

      fails(await adHoc([{ target_type: "DOCTOR", doctor_id: h.ent.Dpend }]), 400, "TARGET_NOT_ACTIVE");
      fails(await adHoc([{ target_type: "DOCTOR", doctor_id: h.ent.Do2 }]), 400, "TARGET_NOT_IN_MR_AREA");
      fails(await adHoc([{ target_type: "DOCTOR", doctor_id: h.ent.Gon20 }]), 409, "TARGET_ALREADY_ON_ROUTE");
      fails(await adHoc([{ target_type: "CHEMIST", chemist_id: h.ent.Chon }]), 409, "TARGET_ALREADY_ON_ROUTE");
      // Malformed bodies never reach the database.
      fails(await adHoc([{ target_type: "DOCTOR", doctor_id: h.ent.Adok, chemist_id: h.ent.Adrej }]), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "POST", `/api/routes/${route}/ad-hoc-stops`, { client_uuid: randomUUID(), targets: [{ target_type: "DOCTOR", doctor_id: h.ent.Adok }], status: "COMPLETED" }), 400, "VALIDATION_ERROR");
      assert.equal(await stopCount(), before, "every refused ad-hoc stop rolled back");

      // The valid ones: a stop has an UNAPPROVED_DEVIATION state, a frozen form and an idempotent client_uuid.
      const uuid = randomUUID();
      const created = ok(await adHoc([{ target_type: "DOCTOR", doctor_id: h.ent.Adok }], uuid), 201);
      assert.equal(created.origin, "MR_AD_HOC");
      assert.equal(created.deviation_status, "UNAPPROVED_DEVIATION");
      assert.equal(created.sequence, before + 1);
      assert.equal(created.targets.length, 1);
      assert.ok(created.targets[0].questionnaire_instance_id);
      adHocTargets.Adok = created.targets[0].route_stop_target_id as string;
      const replay = ok(await adHoc([{ target_type: "DOCTOR", doctor_id: h.ent.Adok }], uuid), 200);
      assert.equal(replay.stop_id, created.stop_id);
      assert.equal(await stopCount(), before + 1);
      fails(await adHoc([{ target_type: "DOCTOR", doctor_id: h.ent.Adok }]), 409, "TARGET_ALREADY_ON_ROUTE");

      const second = ok(await adHoc([{ target_type: "CHEMIST", chemist_id: h.ent.Adrej }]), 201);
      adHocTargets.Adrej = second.targets[0].route_stop_target_id as string;
      const third = ok(await adHoc([{ target_type: "DOCTOR", doctor_id: h.ent.Adlate }]), 201);
      adHocTargets.Adlate = third.targets[0].route_stop_target_id as string;
      assert.equal(await stopCount(), before + 3);

      // The ASM is told once (notification written by the admin path).
      const notes = await num("SELECT count(*) AS n FROM public.notifications WHERE user_id = $1 AND type = 'AD_HOC_STOP_PENDING'", [h.uid("ASM1")]);
      assert.equal(notes, 3);

      // Straight at the table: the guard also binds raw SQL from the MR.
      await h.dbRejects(
        as("MR1", (c) =>
          c.query("INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id) VALUES ($1, 'DOCTOR', $2)", [created.stop_id, h.ent.Dpend]),
        ),
        "42501",
        "TARGET_NOT_IN_MR_AREA",
      );
      await h.dbRejects(
        as("MR1", (c) =>
          c.query("INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id) VALUES ($1, 'DOCTOR', $2)", [created.stop_id, h.ent.Gon20]),
        ),
        "42501",
        "TARGET_ALREADY_ON_ROUTE",
      );
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 2. POST /api/sync/batch                                                  */
  /* ------------------------------------------------------------------------ */

  describe("POST /api/sync/batch", () => {
    it("Trap 1: ON_SITE accepts a sharp Sniper Ping <= 20 m accuracy and <= 50 m distance", async () => {
      gon20Item = visitItem(await targetOf("MR1_TODAY", "Gon20"), { sniper_fix: sniperFix(PIN, 10, 20) });
      const gon50 = visitItem(await targetOf("MR1_TODAY", "Gon50"), { sniper_fix: sniperFix(PIN, 48, 5) });
      const results = await sync("MR1", [gon20Item, gon50]);
      results.forEach(accepted);

      for (const key of ["Gon20", "Gon50"]) {
        assert.equal(await docCount(key), 1, key);
        assert.equal(await targetStatus("MR1_TODAY", key), "ON_SITE");
      }
      const row = (await visitOf(gon20Item.client_uuid))!;
      assert.equal(row.status, "ON_SITE");
      assert.equal(row.met, true);
      assert.equal(row.deviation_status, null);
      assert.equal(row.counts_toward_kpi, true);
      assert.ok(Math.abs(row.sniper_distance_meters - 10) < 0.5, "the server recomputes the distance from the pin");
      assert.ok(row.sync_lag_seconds >= 59 && row.sync_lag_seconds <= 120);
      assert.ok(row.recorded_at.getTime() >= row.occurred_at.getTime());
    });

    it("Trap 1: a watermark (<= 20 m) alone proves SUBMITTED_VIA_WATERMARK and a watermarked DID_NOT_MEET, even with a weak or missing Sniper Ping", async () => {
      const wm45 = visitItem(await targetOf("MR1_TODAY", "Gwm45"), {
        status: "SUBMITTED_VIA_WATERMARK",
        sniper_fix: sniperFix(PIN, 30, 45),
        watermark_fix: watermarkFix(PIN, 12),
      });
      const wmNone = visitItem(await targetOf("MR1_TODAY", "Gwmns"), { status: "SUBMITTED_VIA_WATERMARK", sniper_fix: undefined, watermark_fix: watermarkFix(PIN, 20) });
      const dnm45 = visitItem(await targetOf("MR1_TODAY", "Gdnm45"), {
        status: "DID_NOT_MEET",
        met: false,
        did_not_meet_reason: "Doctor in surgery",
        sniper_fix: sniperFix(PIN, 30, 45),
        watermark_fix: watermarkFix(PIN),
      });
      const dnmNone = visitItem(await targetOf("MR1_TODAY", "Gdnmns"), {
        status: "DID_NOT_MEET",
        met: false,
        did_not_meet_reason: "Clinic closed",
        sniper_fix: undefined,
        watermark_fix: watermarkFix(PIN),
      });
      (await sync("MR1", [wm45, wmNone, dnm45, dnmNone])).forEach(accepted);

      assert.equal(await docCount("Gwm45"), 1);
      assert.equal(await docCount("Gwmns"), 1);
      assert.equal(await docCount("Gdnm45"), 0, "DID_NOT_MEET never counts");
      assert.equal(await docCount("Gdnmns"), 0);
      const row45 = (await visitOf(wm45.client_uuid))!;
      assert.equal(row45.status, "SUBMITTED_VIA_WATERMARK");
      assert.equal(row45.sniper_accuracy_meters, 45);
      assert.equal(row45.watermark_accuracy_meters, 12);
      const rowNone = (await visitOf(wmNone.client_uuid))!;
      assert.equal(rowNone.sniper_latitude, null);
      assert.equal(rowNone.watermark_accuracy_meters, 20);
      const dnm = (await visitOf(dnmNone.client_uuid))!;
      assert.equal(dnm.status, "DID_NOT_MEET");
      assert.equal(dnm.met, false);
      assert.equal(dnm.did_not_meet_reason, "Clinic closed");
      assert.equal(await targetStatus("MR1_TODAY", "Gdnm45"), "DID_NOT_MEET");
    });

    it("Trap 1: a sharp Sniper Ping > 50 m away is rejected for every status (even with a valid watermark) and a weak ON_SITE is a validation failure", async () => {
      const target = await targetOf("MR1_TODAY", "Gfar");
      const honest = visitItem(target, { sniper_fix: sniperFix(PIN, 80, 10) });
      const lying = visitItem(target, { sniper_fix: sniperFix(PIN, 80, 10, 30) }); // device claims 30 m; the server measures 80 m
      const withWatermark = visitItem(target, { status: "SUBMITTED_VIA_WATERMARK", sniper_fix: sniperFix(PIN, 80, 10), watermark_fix: watermarkFix(PIN) });
      const weakOnSite = visitItem(target, { sniper_fix: sniperFix(PIN, 10, 45) });
      const results = await sync("MR1", [honest, lying, withWatermark, weakOnSite]);
      rejected(results[0]!, "SNIPER_TOO_FAR");
      rejected(results[1]!, "SNIPER_TOO_FAR");
      rejected(results[2]!, "SNIPER_TOO_FAR");
      rejected(results[3]!, "VALIDATION_FAILED");
      assert.equal(await targetStatus("MR1_TODAY", "Gfar"), "PLANNED");
      assert.equal(await docCount("Gfar"), 0);
      for (const item of [honest, lying, withWatermark, weakOnSite]) assert.equal(await visitCount(item.client_uuid), 0);
    });

    it("savepoint isolation: valid items commit, a replay is ACCEPTED without double counting, only the invalid item is REJECTED", async () => {
      const sok = visitItem(await targetOf("MR1_TODAY", "Sok"), { stock_checks: [{ product_id: h.ids.P1, quantity: 6 }] });
      const sdiv = closingItem("MR_DIVERTED", await targetOf("MR1_TODAY", "Sdiv"));
      // Sbad writes a visit and then fails on the shelf stock FK: everything it wrote must vanish.
      const sbad = visitItem(await targetOf("MR1_TODAY", "Sbad"), { stock_checks: [{ product_id: randomUUID(), quantity: 3 }] });

      const results = await sync("MR1", [sok, gon20Item, sbad, sdiv]);
      accepted(results[0]!);
      accepted(results[1]!); // Gon20's replay
      rejected(results[2]!, "NOT_FOUND");
      accepted(results[3]!);

      assert.equal(await docCount("Gon20"), 1, "the replay never double-increments total_visit_count");
      assert.equal(await visitCount(gon20Item.client_uuid), 1);
      assert.equal(await docCount("Sok"), 1);
      assert.equal(await visitCount(sbad.client_uuid), 0);
      assert.equal(await docCount("Sbad"), 0);
      assert.equal(await targetStatus("MR1_TODAY", "Sbad"), "PLANNED");
      assert.equal(await targetStatus("MR1_TODAY", "Sdiv"), "MR_DIVERTED");
      assert.equal(await docCount("Sdiv"), 0);
      assert.deepEqual((await stockRows(sok.client_uuid)).map((r) => r.quantity), [6]);

      // Replaying the whole batch changes nothing at all.
      const visitsBefore = await num("SELECT count(*) AS n FROM public.visits");
      const replay = await sync("MR1", [sok, sdiv]);
      replay.forEach(accepted);
      assert.equal(await num("SELECT count(*) AS n FROM public.visits"), visitsBefore);
      assert.equal(await docCount("Sok"), 1);
    });

    it("validates the envelope (400), the role (403) and never reveals another MR's targets", async () => {
      fails(await call("MR1", "POST", "/api/sync/batch", { items: [] }), 400, "VALIDATION_ERROR");
      const dup = pingItem(-5);
      fails(await call("MR1", "POST", "/api/sync/batch", { items: [dup, dup] }), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "POST", "/api/sync/batch", { items: Array.from({ length: 101 }, () => pingItem(-5)) }), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "POST", "/api/sync/batch", { items: [pingItem(-5)], extra: true }), 400, "VALIDATION_ERROR");
      assert.equal((await call("CEO", "POST", "/api/sync/batch", { items: [pingItem(-5)] })).status, 403);
      assert.equal((await call(null, "POST", "/api/sync/batch", { items: [pingItem(-5)] })).status, 401);

      // MR2 posting against MR1's target: indistinguishable from a target that does not exist.
      const foreign = await sync("MR2", [visitItem(await targetOf("MR1_TODAY", "Qz0")), closingItem("MR_DIVERTED", await targetOf("MR1_TODAY", "Qz0"))]);
      rejected(foreign[0]!, "NOT_FOUND");
      rejected(foreign[1]!, "NOT_FOUND");
      assert.equal(await targetStatus("MR1_TODAY", "Qz0"), "PLANNED");

      // A closed target cannot be closed again with a different client_uuid.
      rejected((await sync("MR1", [closingItem("MR_DIVERTED", await targetOf("MR1_TODAY", "Sdiv"))]))[0]!, "TARGET_ALREADY_CLOSED");
    });

    it("Section A: 0-2 unanswered submit normally, 3-4 carry unanswered_count for the ASM badge, 5/5 is ALL_QUESTIONS_UNANSWERED", async () => {
      const items = await Promise.all(
        [0, 2, 3, 4].map(async (n) => visitItem(await targetOf("MR1_TODAY", `Qz${n}`), { answers: answersFor("D", 1, n), general_note: `note ${n}` })),
      );
      (await sync("MR1", items)).forEach(accepted);

      const expected: Record<number, number> = { 0: 0, 2: 2, 3: 3, 4: 4 };
      for (const n of [0, 2, 3, 4]) {
        assert.equal(await docCount(`Qz${n}`), 1, `Qz${n} still counts as a visit`);
        const [visit] = await listVisits("ASM1", `doctorId=${h.ent[`Qz${n}`]}`);
        assert.equal(visit!.unanswered_count, expected[n], `Qz${n}`);
        assert.equal(visit!.status, "ON_SITE");
      }
      // The answers are stored append-only with the DID_NOT_GET_ANSWER marker, and the form is SUBMITTED.
      const [form] = await owner<{ status: string; visit_id: string }>("SELECT status::text AS status, visit_id FROM public.questionnaire_instances WHERE doctor_id = $1", [h.ent.Qz3]);
      assert.equal(form!.status, "SUBMITTED");
      assert.equal(await num("SELECT count(*) AS n FROM public.questionnaire_response_items i JOIN public.questionnaire_instances q ON q.id = i.instance_id WHERE q.doctor_id = $1", [h.ent.Qz3]), 5);
      assert.equal(
        await num(
          `SELECT count(*) AS n FROM public.questionnaire_response_items i JOIN public.questionnaire_instances q ON q.id = i.instance_id
           WHERE q.doctor_id = $1 AND i.selected_value @> '["DID_NOT_GET_ANSWER"]'::jsonb`,
          [h.ent.Qz3],
        ),
        3,
      );

      const target = await targetOf("MR1_TODAY", "Qz5");
      const all = visitItem(target, { answers: answersFor("D", 1, 5) });
      const bogus = visitItem(target, { answers: [{ question_key: "NOT_A_QUESTION", selected_value: ["Yes"], answered_at: iso(-100) }] });
      const results = await sync("MR1", [all, bogus]);
      rejected(results[0]!, "ALL_QUESTIONS_UNANSWERED");
      rejected(results[1]!, "QUESTIONNAIRE_MISMATCH");
      assert.equal(await docCount("Qz5"), 0);
      assert.equal(await targetStatus("MR1_TODAY", "Qz5"), "PLANNED");
      const [pending] = await owner<{ status: string }>("SELECT status::text AS status FROM public.questionnaire_instances WHERE doctor_id = $1", [h.ent.Qz5]);
      assert.equal(pending!.status, "PENDING");
    });

    it("Shelf Stock: Chemists and zero-linked Dispensing Doctors save stock checks; DID_NOT_MEET keeps total_visit_count frozen", async () => {
      const dzero = visitItem(await targetOf("MR1_TODAY", "Dzero"), { stock_checks: [{ product_id: h.ids.P1, quantity: 5 }] });
      const dzero2 = visitItem(await targetOf("MR1_TODAY", "Dzero2"), {
        status: "DID_NOT_MEET",
        met: false,
        did_not_meet_reason: "Stepped out",
        sniper_fix: undefined,
        watermark_fix: watermarkFix(PIN),
        stock_checks: [{ product_id: h.ids.P1, quantity: 2 }, { product_id: h.ids.P2, quantity: 7 }],
      });
      const chon = visitItem(await targetOf("MR1_TODAY", "Chon"), { answers: answersFor("C", 1, 1), stock_checks: [{ product_id: h.ids.P2, quantity: 3 }] });
      const chdnm = visitItem(await targetOf("MR1_TODAY", "Chdnm"), {
        status: "DID_NOT_MEET",
        met: false,
        did_not_meet_reason: "Owner away",
        sniper_fix: undefined,
        watermark_fix: watermarkFix(PIN),
        stock_checks: [{ product_id: h.ids.P1, quantity: 4 }],
      });
      const dlinked = visitItem(await targetOf("MR1_TODAY", "Dlinked"), { stock_checks: [{ product_id: h.ids.P1, quantity: 1 }] });
      const zeroQty = visitItem(await targetOf("MR1_TODAY", "Eod1"), { stock_checks: [{ product_id: h.ids.P1, quantity: 0 }] });
      const results = await sync("MR1", [dzero, dzero2, chon, chdnm, dlinked, zeroQty]);
      for (const r of results.slice(0, 4)) accepted(r);
      rejected(results[4]!, "STOCK_CHECK_NOT_ALLOWED");
      rejected(results[5]!, "VALIDATION_FAILED");

      assert.equal(await docCount("Dzero"), 1);
      assert.equal(await docCount("Dzero2"), 0, "DID_NOT_MEET leaves total_visit_count frozen");
      assert.equal(await chemCount("Chon"), 1);
      assert.equal(await chemCount("Chdnm"), 0);
      assert.equal(await docCount("Dlinked"), 0);
      assert.deepEqual((await stockRows(dzero2.client_uuid)).map((r) => r.quantity), [2, 7]);
      assert.deepEqual((await stockRows(chdnm.client_uuid)).map((r) => r.quantity), [4]);
      assert.equal((await stockRows(dlinked.client_uuid)).length, 0);

      // GET .../stock-history: only what the caller may see, newest first, rejected-visit rows excluded later.
      const chemist = ok(await call("ASM1", "GET", `/api/chemists/${h.ent.Chon}/stock-history`));
      assert.equal(chemist.items.length, 1);
      assert.equal(chemist.items[0].quantity, 3);
      assert.equal(chemist.items[0].product_name, "Cough Syrup");
      assert.deepEqual(Object.keys(chemist.items[0]).sort(), ["id", "occurred_at", "packaging", "product_id", "product_name", "quantity", "visit_id"]);
      const doctor = ok(await call("ASM1", "GET", `/api/doctors/${h.ent.Dzero2}/stock-history`));
      assert.deepEqual(doctor.items.map((i: Json) => i.quantity).sort(), [2, 7]);
      const filtered = ok(await call("RBM1", "GET", `/api/doctors/${h.ent.Dzero2}/stock-history?productId=${h.ids.P2}`));
      assert.deepEqual(filtered.items.map((i: Json) => i.quantity), [7]);
      assert.equal(ok(await call("CEO", "GET", `/api/doctors/${h.ent.Dzero}/stock-history`)).items.length, 1);
      assert.equal(ok(await call("ASM1", "GET", `/api/doctors/${h.ent.Dlinked}/stock-history`)).items.length, 0);
      fails(await call("ASM2", "GET", `/api/doctors/${h.ent.Dzero2}/stock-history`), 404, "DOCTOR_NOT_FOUND");
      assert.equal((await call("MR1", "GET", `/api/doctors/${h.ent.Dzero2}/stock-history`)).status, 403);

      // The visits list carries the same Section B rows.
      const [listed] = await listVisits("ASM1", `doctorId=${h.ent.Dzero2}`);
      assert.deepEqual(listed!.stock_checks.map((s: Json) => s.quantity).sort(), [2, 7]);
      assert.equal(listed!.stock_checks[0].packaging.length > 0, true);

      // Stock checks are append-only and an ASM can never insert one.
      await h.dbRejects(as("MR1", (c) => c.query("UPDATE public.visit_stock_checks SET quantity = 99")), "42501", /permission denied/);
      await h.dbRejects(as("MR1", (c) => c.query("DELETE FROM public.visit_stock_checks")), "42501", /permission denied/);
      const [visit] = await owner<{ id: string }>("SELECT id FROM public.visits WHERE client_uuid = $1", [dzero.client_uuid]);
      await h.dbRejects(
        as("ASM1", (c) =>
          c.query("INSERT INTO public.visit_stock_checks (visit_id, doctor_id, product_id, quantity, occurred_at) VALUES ($1, $2, $3, 1, now())", [visit!.id, h.ent.Dzero, h.ids.P2]),
        ),
        "42501",
        /row-level security/,
      );
    });

    it("Trap 3: YELLOW_ALERT and LEFT_WITHOUT_SUBMIT persist idempotently as YELLOW / RED alerts", async () => {
      const yellow = closingItem("YELLOW_ALERT", await targetOf("MR1_TODAY", "Yel1"), { gray_zone_started_at: iso(-1900), distance_meters: 120 });
      const left = closingItem("LEFT_WITHOUT_SUBMIT", await targetOf("MR1_TODAY", "Lws1"), { arrived_at: iso(-1200), distance_meters: 400 });
      (await sync("MR1", [yellow, left])).forEach(accepted);
      (await sync("MR1", [yellow, left])).forEach(accepted); // replay

      const alertRow = async (uuid: string) => (await owner("SELECT * FROM public.field_alerts WHERE client_uuid = $1", [uuid]))[0]!;
      const y = await alertRow(yellow.client_uuid);
      assert.equal(y.alert_type, "YELLOW_ALERT");
      assert.equal(y.subject_user_id, h.uid("MR1"));
      assert.equal(y.doctor_id, h.ent.Yel1);
      assert.equal(y.distance_meters, 120);
      const r = await alertRow(left.client_uuid);
      assert.equal(r.alert_type, "RED_ALERT");
      assert.equal(r.doctor_id, h.ent.Lws1);
      assert.equal(await alertCount("YELLOW_ALERT", "MR1"), 1);
      assert.equal(await alertCount("RED_ALERT", "MR1"), 1);

      // Yellow never closes the target; the MR can still submit it. Left-without-submit closes it and never counts.
      assert.equal(await targetStatus("MR1_TODAY", "Yel1"), "PLANNED");
      assert.equal(await targetStatus("MR1_TODAY", "Lws1"), "LEFT_WITHOUT_SUBMIT");
      assert.equal(await docCount("Lws1"), 0);
      assert.equal(await visitCount(left.client_uuid), 1);
      accepted((await sync("MR1", [visitItem(await targetOf("MR1_TODAY", "Yel1"))]))[0]!);
      assert.equal(await docCount("Yel1"), 1);

      // The alert is rolled up to the whole chain.
      for (const who of ["ASM1", "RBM1", "SM", "CEO"]) {
        const listed = ok(await call(who, "GET", "/api/alerts?limit=100")).items as Json[];
        assert.ok(listed.some((a) => a.id === r.id), `${who} sees the Red Alert`);
      }
      // Someone else's target cannot raise an alert.
      rejected((await sync("MR2", [closingItem("YELLOW_ALERT", await targetOf("MR1_TODAY", "Yel1"))]))[0]!, "NOT_FOUND");
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 3. Ad-hoc approval, Joint Visits, End Route                              */
  /* ------------------------------------------------------------------------ */

  describe("ad-hoc approval (9:30 PM IST)", () => {
    let adok: Json;
    let adrej: Json;
    let adlate: Json;
    let adrejStock: string;

    it("an ad-hoc visit never counts toward total_visit_count until the ASM approves", async () => {
      // The 21:30 IST review window belongs to the route date; late in the evening, move the route to tomorrow.
      const [clock] = await owner<{ m: number }>("SELECT (extract(hour FROM now() AT TIME ZONE 'Asia/Kolkata') * 60 + extract(minute FROM now() AT TIME ZONE 'Asia/Kolkata'))::int AS m");
      if (clock!.m >= 21 * 60 + 15) await setPlanDate("MR1_TODAY", addDays(h.today, 1));

      adok = visitItem(adHocTargets.Adok!, { answers: answersFor("D", 1, 0) });
      adrej = visitItem(adHocTargets.Adrej!, { answers: answersFor("C", 1, 0), stock_checks: [{ product_id: h.ids.P1, quantity: 4 }] });
      adlate = visitItem(adHocTargets.Adlate!, { answers: answersFor("D", 1, 0) });
      adrejStock = adrej.client_uuid;
      (await sync("MR1", [adok, adrej, adlate])).forEach(accepted);

      for (const item of [adok, adrej, adlate]) {
        const row = (await visitOf(item.client_uuid))!;
        assert.equal(row.status, "ON_SITE");
        assert.equal(row.deviation_status, "UNAPPROVED_DEVIATION");
        assert.equal(row.counts_toward_kpi, false);
      }
      assert.equal(await docCount("Adok"), 0);
      assert.equal(await chemCount("Adrej"), 0);
      assert.equal(await docCount("Adlate"), 0);

      const pending = await listVisits("ASM1", "deviationStatus=UNAPPROVED_DEVIATION");
      assert.equal(pending.length, 3);
      assert.ok(pending.every((v) => v.stop_origin === "MR_AD_HOC" && v.counts_toward_kpi === false));
      // Until it is decided the pending visit's shelf stock is still visible.
      assert.equal(ok(await call("ASM1", "GET", `/api/chemists/${h.ent.Adrej}/stock-history`)).items.length, 1);
    });

    it("only the direct ASM may decide; APPROVED counts the visit once, REJECTED never does", async () => {
      const decide = (who: string, clientUuid: string, body: Json) =>
        visitOf(clientUuid).then((v) => call(who, "POST", `/api/visits/${v!.id}/ad-hoc-decision`, body));

      fails(await decide("ASM2", adok.client_uuid, { decision: "APPROVED" }), 404, "VISIT_NOT_FOUND");
      assert.equal((await decide("RBM1", adok.client_uuid, { decision: "APPROVED" })).status, 403);
      assert.equal((await decide("MR1", adok.client_uuid, { decision: "APPROVED" })).status, 403);
      fails(await decide("ASM1", adok.client_uuid, { decision: "MAYBE" }), 400, "VALIDATION_ERROR");
      fails(await decide("ASM1", adok.client_uuid, { decision: "APPROVED", counts_toward_kpi: true }), 400, "VALIDATION_ERROR");
      assert.equal(await docCount("Adok"), 0);

      const approved = ok(await decide("ASM1", adok.client_uuid, { decision: "APPROVED" }));
      assert.equal(approved.deviation_status, "APPROVED");
      assert.equal(approved.counts_toward_kpi, true);
      assert.equal(await docCount("Adok"), 1);
      assert.equal((await visitOf(adok.client_uuid))!.approved_by, h.uid("ASM1"));
      const [stop] = await owner<{ deviation_status: string }>("SELECT deviation_status::text AS deviation_status FROM public.route_plan_stops WHERE id = $1", [(await visitOf(adok.client_uuid))!.route_plan_stop_id]);
      assert.equal(stop!.deviation_status, "APPROVED");

      fails(await decide("ASM1", adok.client_uuid, { decision: "APPROVED" }), 409, "AD_HOC_ALREADY_DECIDED");
      fails(await decide("ASM1", adok.client_uuid, { decision: "REJECTED" }), 409, "AD_HOC_ALREADY_DECIDED");
      assert.equal(await docCount("Adok"), 1, "a repeat decision never counts twice");

      const rejectedDecision = ok(await decide("ASM1", adrej.client_uuid, { decision: "REJECTED" }));
      assert.equal(rejectedDecision.deviation_status, "REJECTED");
      assert.equal(rejectedDecision.counts_toward_kpi, false);
      assert.equal(await chemCount("Adrej"), 0);

      // Rejection voids the frozen form (the ASM has no UPDATE on questionnaire_instances) ...
      const [form] = await owner<{ status: string }>("SELECT status::text AS status FROM public.questionnaire_instances WHERE chemist_id = $1", [h.ent.Adrej]);
      assert.equal(form!.status, "INVALIDATED");
      // ... and its Section B rows leave the stock history, though the append-only rows themselves remain.
      assert.equal(ok(await call("ASM1", "GET", `/api/chemists/${h.ent.Adrej}/stock-history`)).items.length, 0);
      assert.equal((await stockRows(adrejStock)).length, 1);

      // A planned (non ad-hoc) visit is not decidable.
      const planned = (await visitOf(gon20Item.client_uuid as string))!;
      fails(await call("ASM1", "POST", `/api/visits/${planned.id}/ad-hoc-decision`, { decision: "APPROVED" }), 409, "VISIT_NOT_AD_HOC");
    });

    it("after 21:30 IST on the route date nobody can decide any more (API and RLS)", async () => {
      const lateVisit = (await visitOf(adlate.client_uuid))!;
      await setPlanDate("MR1_TODAY", addDays(h.today, -1));
      try {
        fails(await call("ASM1", "POST", `/api/visits/${lateVisit.id}/ad-hoc-decision`, { decision: "APPROVED" }), 409, "AD_HOC_DECISION_WINDOW_CLOSED");
        // Straight at the table: the policy hides the row, so nothing is updated.
        await as("ASM1", (c) =>
          c.query("UPDATE public.visits SET deviation_status = 'APPROVED', counts_toward_kpi = true, approved_by = $2, approved_at = now() WHERE id = $1", [lateVisit.id, h.uid("ASM1")]),
        ).catch(() => undefined);
        const after = (await visitOf(adlate.client_uuid))!;
        assert.equal(after.deviation_status, "UNAPPROVED_DEVIATION");
        assert.equal(after.counts_toward_kpi, false);
        assert.equal(await docCount("Adlate"), 0);
      } finally {
        await setPlanDate("MR1_TODAY", h.today);
      }
    });
  });

  describe("Joint Visit cards", () => {
    const cardIds: Record<string, string> = {};

    it("builds cards only for completed pins: single pin, MAIN_GATE needs every doctor, qualifying visit required, late card is EXPIRED", async () => {
      assert.equal((await cardsOf("MR1_TODAY")).length, 0, "a normal workday raises no card");

      // Single doctor pin.
      const dj1 = visitItem(await targetOf("MR3_TODAY", "Dj1"));
      accepted((await sync("MR3", [dj1]))[0]!);
      let cards = await cardsOf("MR3_TODAY");
      assert.equal(cards.length, 1);
      const card = cards[0]!;
      assert.equal(card.doctor_id, h.ent.Dj1);
      assert.equal(card.status, "PENDING");
      assert.equal(card.asm_user_id, h.uid("ASM2"));
      assert.ok(Math.abs(card.pin_latitude - PIN.lat) < 1e-9 && Math.abs(card.pin_longitude - PIN.lon) < 1e-9);
      assert.equal(card.window_started_at.getTime(), (await visitOf(dj1.client_uuid))!.occurred_at.getTime(), "the window starts at the device finish time");
      assert.equal(card.window_expires_at.getTime() - card.window_started_at.getTime(), 30 * 60_000);
      assert.equal(card.answered_at, null);

      // MAIN_GATE: three doctors share one pin; the card exists only once all three are finished.
      const mg1 = visitItem(await targetOf("MR3_TODAY", "Mg1"), { sniper_fix: sniperFix(MG_PIN, 0, 10) });
      accepted((await sync("MR3", [mg1]))[0]!);
      assert.equal((await cardsOf("MR3_TODAY")).length, 1);
      const mg2 = visitItem(await targetOf("MR3_TODAY", "Mg2"), {
        status: "DID_NOT_MEET",
        met: false,
        did_not_meet_reason: "In OT",
        sniper_fix: undefined,
        watermark_fix: watermarkFix(MG_PIN),
      });
      accepted((await sync("MR3", [mg2]))[0]!);
      assert.equal((await cardsOf("MR3_TODAY")).length, 1, "two of three doctors done: still no card");
      accepted((await sync("MR3", [closingItem("MR_DIVERTED", await targetOf("MR3_TODAY", "Mg3"))]))[0]!);
      cards = await cardsOf("MR3_TODAY");
      assert.equal(cards.length, 2);
      const gate = cards.find((c) => c.doctor_id === h.ent.Mg1)!;
      assert.ok(gate, "the single card sits on the pin-owning doctor");
      assert.equal(cards.filter((c) => c.doctor_id === h.ent.Mg2 || c.doctor_id === h.ent.Mg3).length, 0);
      assert.ok(Math.abs(gate.pin_latitude - MG_PIN.lat) < 1e-9);
      assert.equal(gate.status, "PENDING");

      // A chemist that finished long ago: the card is stored EXPIRED. A pin with no submit / DNM visit gets none.
      accepted((await sync("MR3", [visitItem(await targetOf("MR3_TODAY", "Cj1"), { status: "DID_NOT_MEET", met: false, did_not_meet_reason: "Shut", sniper_fix: undefined, watermark_fix: watermarkFix(PIN) }, { occurred_at: iso(-3600) })]))[0]!);
      accepted((await sync("MR3", [closingItem("EOD_AUTO_DIVERT", await targetOf("MR3_TODAY", "Cj2"))]))[0]!);
      accepted((await sync("MR3", [visitItem(await targetOf("MR3_TODAY", "Dj2"))]))[0]!);
      cards = await cardsOf("MR3_TODAY");
      assert.equal(cards.length, 4, "Dj1, MAIN_GATE, Cj1 and Dj2 (Cj2 had no qualifying visit)");
      assert.equal((await cardFor("Cj1")).status, "EXPIRED");
      assert.equal((await owner("SELECT 1 FROM public.joint_visit_cards WHERE chemist_id = $1", [h.ent.Cj2])).length, 0);
      assert.equal(await alertCount("RED_ALERT", "MR3"), 0, "EOD auto-divert raises no Red Alert");
      for (const key of ["Dj1", "Mg1", "Cj1", "Dj2"]) cardIds[key] = (await cardFor(key)).id as string;

      // The visit counts follow the usual rules.
      assert.equal(await docCount("Dj1"), 1);
      assert.equal(await docCount("Mg1"), 1);
      assert.equal(await docCount("Mg2"), 0);
      assert.equal(await docCount("Mg3"), 0);
    });

    it("GET /api/joint-visits: ASM / RBM / Senior Manager see the subtree; CEO and MR get 403", async () => {
      const list = async (who: string, query = "") => ok(await call(who, "GET", `/api/joint-visits${query}`));
      assert.equal((await list("ASM2")).items.length, 4);
      assert.equal((await list("RBM1")).items.length, 4);
      assert.equal((await list("SM")).items.length, 4);
      assert.equal((await list("ASM1")).items.length, 0);
      assert.equal((await list("RBM2")).items.length, 0);
      for (const who of ["CEO", "MR3", "MR1"]) assert.equal((await call(who, "GET", "/api/joint-visits")).status, 403, who);
      assert.equal((await call(null, "GET", "/api/joint-visits")).status, 401);

      assert.equal((await list("ASM2", "?status=PENDING")).items.length, 3);
      assert.equal((await list("ASM2", "?status=EXPIRED")).items.length, 1);
      assert.equal((await list("ASM2", "?search=Dj1")).items.length, 1);
      assert.equal((await list("ASM2", `?mrId=${h.uid("MR3")}`)).items.length, 4);
      fails(await call("ASM2", "GET", "/api/joint-visits?status=BOGUS"), 400, "VALIDATION_ERROR");

      const page1 = await list("ASM2", "?limit=3");
      assert.equal(page1.items.length, 3);
      assert.ok(page1.nextCursor);
      const page2 = await list("ASM2", `?limit=3&cursor=${page1.nextCursor}`);
      assert.equal(page2.items.length, 1);
      assert.equal(page2.nextCursor, null);

      const item = (await list("ASM2", "?search=Dj1")).items[0] as Json;
      assert.equal(item.target_name, "Dr. Field Dj1");
      assert.equal(item.mr_name, "MR3");
      assert.equal("answer_client_uuid" in item, false, "internals are never projected");
    });

    it("POST /api/joint-visits/:id/respond enforces accuracy <= 20 m, distance <= 250 m, the 30-minute window and a coaching note", async () => {
      const respond = (who: string, cardKey: string, body: Json) =>
        call(who, "POST", `/api/joint-visits/${cardIds[cardKey]}/respond`, { client_uuid: randomUUID(), answered_at: iso(0), ...body });
      const yes = (snapshot: Json, coaching_note = "Reviewed the pitch") => ({ answer: "YES", coaching_note, snapshot });
      const status = async (cardKey: string) => (await owner<{ status: string }>("SELECT status::text AS status FROM public.joint_visit_cards WHERE id = $1", [cardIds[cardKey]]))[0]!.status;

      // Not this card's ASM / not an ASM.
      fails(await respond("ASM1", "Dj1", yes(snap(0, 10))), 404, "JOINT_VISIT_NOT_FOUND");
      assert.equal((await respond("RBM1", "Dj1", yes(snap(0, 10)))).status, 403);
      assert.equal((await respond("MR3", "Dj1", { answer: "NO" })).status, 403);

      // Body validation: the note and the snapshot are mandatory for YES; NO carries neither.
      fails(await respond("ASM2", "Dj1", { answer: "YES", snapshot: snap(0, 10) }), 400, "VALIDATION_ERROR");
      fails(await respond("ASM2", "Dj1", { answer: "YES", coaching_note: "   ", snapshot: snap(0, 10) }), 400, "VALIDATION_ERROR");
      fails(await respond("ASM2", "Dj1", { answer: "YES", coaching_note: "Good" }), 400, "VALIDATION_ERROR");
      fails(await respond("ASM2", "Dj2", { answer: "NO", coaching_note: "nope" }), 400, "VALIDATION_ERROR");

      // Server-verified GPS rules: each failure leaves the card PENDING for a retry.
      fails(await respond("ASM2", "Dj1", yes(snap(0, 45))), 422, "JOINT_ACCURACY_TOO_LOW");
      fails(await respond("ASM2", "Dj1", yes(snap(300, 10))), 422, "JOINT_OUT_OF_RANGE");
      fails(await respond("ASM2", "Dj1", yes(snap(0, 10, -7200))), 422, "JOINT_CAPTURE_OUT_OF_WINDOW");
      assert.equal(await status("Dj1"), "PENDING");

      // Boundary: 20 m accuracy and 249 m distance pass; the distance is measured by the server.
      const uuid = randomUUID();
      const done = ok(await call("ASM2", "POST", `/api/joint-visits/${cardIds.Dj1}/respond`, { client_uuid: uuid, answered_at: iso(0), ...yes(snap(249, 20), "  Reviewed pitch  ") }));
      assert.equal(done.status, "JOINT_VISIT");
      const stored = await cardFor("Dj1");
      assert.equal(stored.coaching_note, "Reviewed pitch");
      assert.equal(stored.asm_accuracy_meters, 20);
      assert.ok(Math.abs(stored.asm_distance_meters - 249) < 1, String(stored.asm_distance_meters));

      // Idempotent replay with the same client_uuid; another answer is a conflict.
      const replay = ok(await call("ASM2", "POST", `/api/joint-visits/${cardIds.Dj1}/respond`, { client_uuid: uuid, answered_at: iso(0), ...yes(snap(249, 20)) }));
      assert.equal(replay.status, "JOINT_VISIT");
      fails(await respond("ASM2", "Dj1", { answer: "NO" }), 409, "JOINT_ALREADY_DECIDED");
      assert.equal((await cardFor("Dj1")).coaching_note, "Reviewed pitch");

      // The database trigger holds even for raw SQL from the ASM: a blank coaching note is refused.
      await h.dbRejects(
        as("ASM2", (c) =>
          c.query(
            `UPDATE public.joint_visit_cards
             SET status = 'JOINT_VISIT', answer_client_uuid = $2, answered_at = now(), asm_latitude = $3, asm_longitude = $4,
                 asm_accuracy_meters = 10, asm_captured_at = now(), coaching_note = '   '
             WHERE id = $1`,
            [cardIds.Dj2, randomUUID(), PIN.lat, PIN.lon],
          ),
        ),
        "42501",
        "JOINT_NOTE_REQUIRED",
      );
      assert.equal(await status("Dj2"), "PENDING");

      // NO locks the card immediately with no GPS proof or note.
      const no = ok(await respond("ASM2", "Dj2", { answer: "NO" }));
      assert.equal(no.status, "NO");
      const dj2 = await cardFor("Dj2");
      assert.equal(dj2.coaching_note, null);
      assert.equal(dj2.asm_latitude, null);

      // An already expired card refuses answers.
      fails(await respond("ASM2", "Cj1", { answer: "NO" }), 409, "JOINT_WINDOW_EXPIRED");

      // The offline path: a failed GPS check is retryable and the card stays PENDING; once the window has passed
      // the answer is refused and the lazy EXPIRED stamp is kept.
      const retry = (await sync("ASM2", [jointItem(cardIds.Mg1!, { answer: "YES", coaching_note: "Joint call", snapshot: snap(0, 45) })]))[0]!;
      rejected(retry, "JOINT_ACCURACY_TOO_LOW", true);
      assert.equal(await status("Mg1"), "PENDING");
      await owner("UPDATE public.joint_visit_cards SET window_started_at = now() - interval '2 hours', window_expires_at = now() - interval '1 minute' WHERE id = $1", [cardIds.Mg1]);
      fails(await respond("ASM2", "Mg1", { answer: "NO" }), 409, "JOINT_WINDOW_EXPIRED");
      assert.equal(await status("Mg1"), "EXPIRED");

      const final = ok(await call("ASM2", "GET", "/api/joint-visits?limit=100")).items as Json[];
      assert.deepEqual(final.map((c) => c.status).sort(), ["EXPIRED", "EXPIRED", "JOINT_VISIT", "NO"]);
    });
  });

  describe("POST /api/routes/:id/end", () => {
    it("closes every remaining target as EOD_AUTO_DIVERT without a Red Alert and is idempotent", async () => {
      const route = h.route.MR1_TODAY;
      const open = await num("SELECT count(*) AS n FROM public.route_stop_targets t JOIN public.route_plan_stops s ON s.id = t.route_plan_stop_id WHERE s.route_plan_id = $1 AND t.status = 'PLANNED'", [route]);
      const total = await num("SELECT count(*) AS n FROM public.route_stop_targets t JOIN public.route_plan_stops s ON s.id = t.route_plan_stop_id WHERE s.route_plan_id = $1", [route]);
      assert.ok(open >= 5, `MR1 still has open targets (${open})`);
      const reds = await alertCount("RED_ALERT", "MR1");
      const sumCounts = () =>
        num("SELECT (COALESCE((SELECT sum(total_visit_count) FROM public.doctors), 0) + COALESCE((SELECT sum(total_visit_count) FROM public.chemists), 0)) AS n");
      const countsBefore = await sumCounts();

      fails(await call("MR1", "POST", `/api/routes/${route}/end`, { ended_at: iso(3600), eod_note: EOD_NOTE }), 400, "OCCURRED_AT_IN_FUTURE");
      fails(await call("MR1", "POST", `/api/routes/${route}/end`, { bogus: 1, eod_note: EOD_NOTE }), 400, "VALIDATION_ERROR");
      fails(await call("MR2", "POST", `/api/routes/${route}/end`, { eod_note: EOD_NOTE }), 404, "ROUTE_NOT_FOUND");
      assert.equal((await call("ASM1", "POST", `/api/routes/${route}/end`, { eod_note: EOD_NOTE })).status, 403);

      const ended = ok(await call("MR1", "POST", `/api/routes/${route}/end`, { eod_note: EOD_NOTE }));
      assert.equal(ended.summary.total_targets, total);
      assert.equal(ended.summary.eod_auto_diverted, open);
      const s = ended.summary as Record<string, number>;
      assert.equal(s.visited! + s.did_not_meet! + s.mr_diverted! + s.left_without_submit! + s.eod_auto_diverted!, total, "every target has exactly one outcome");
      assert.equal(s.left_without_submit, 1);
      assert.equal(s.ad_hoc_pending_approval, 1, "Adlate was never decided");

      assert.equal(await num("SELECT count(*) AS n FROM public.visits WHERE route_plan_id = $1 AND status = 'EOD_AUTO_DIVERT'", [route]), open);
      assert.equal(await num("SELECT count(*) AS n FROM public.route_stop_targets t JOIN public.route_plan_stops s ON s.id = t.route_plan_stop_id WHERE s.route_plan_id = $1 AND t.status = 'PLANNED'", [route]), 0);
      assert.equal(await alertCount("RED_ALERT", "MR1"), reds, "EOD auto-divert never raises a Red Alert");
      assert.equal(await sumCounts(), countsBefore, "EOD auto-divert never touches total_visit_count");
      assert.equal(await targetStatus("MR1_TODAY", "Gfar"), "EOD_AUTO_DIVERT");

      // Repeat calls change nothing.
      const visitsBefore = await num("SELECT count(*) AS n FROM public.visits");
      const again = ok(await call("MR1", "POST", `/api/routes/${route}/end`, { eod_note: EOD_NOTE }));
      assert.equal(again.route_ended_at, ended.route_ended_at);
      assert.deepEqual(again.summary, ended.summary);
      assert.equal(await num("SELECT count(*) AS n FROM public.visits"), visitsBefore);

      // The route is now closed to new work; late sync items for closed targets are refused (sweeps are no-ops).
      fails(
        await call("MR1", "POST", `/api/routes/${route}/ad-hoc-stops`, { client_uuid: randomUUID(), targets: [{ target_type: "DOCTOR", doctor_id: h.ent.Dpend }] }),
        409,
        "ROUTE_ALREADY_ENDED",
      );
      const closed = await targetOf("MR1_TODAY", "Eod1");
      rejected((await sync("MR1", [visitItem(closed)]))[0]!, "TARGET_ALREADY_CLOSED");
      accepted((await sync("MR1", [closingItem("EOD_AUTO_DIVERT", closed)]))[0]!);
      await h.dbRejects(as("MR1", (c) => c.query("UPDATE public.route_plans SET route_ended_at = NULL WHERE id = $1", [route])), "42501", "ROUTE_LIFECYCLE_LOCKED");
    });
  });
});