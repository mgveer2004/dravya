import "./support/quiet.ts";
import { routeAutoCloseMs } from "@dravya/shared";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { bootCheck } from "../src/db/boot-check.ts";
import { closingItem, createFieldHarness, iso, visitItem, type Harness, type Json } from "./support/field-harness.ts";

/**
 * Step 4.4 Pass 3.5A (migration 0017): offline AD_HOC_STOP_ADDED, revisiting an MR_DIVERTED target, ROUTE_ENDED with
 * the mandatory End Route note, and the 11:30 PM IST auto-close that keeps working with eod_note = NULL. Real Express
 * HTTP over PGlite with forced RLS; one scenario runs top to bottom.
 */
describe("flexible route day: ad-hoc sync, revisitable diverts, End Route note (HTTP + PGlite)", () => {
  let h: Harness;
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const num = async (text: string, params: unknown[] = []) => Number((await owner<{ n: string | number }>(text, params))[0]!.n);
  const accepted = (r: Json) => assert.equal(r.status, "ACCEPTED", JSON.stringify(r));
  const rejected = (r: Json, code: string) => {
    assert.equal(r.status, "REJECTED", JSON.stringify(r));
    assert.equal(r.error_code, code, JSON.stringify(r));
  };
  const docCount = (key: string) => num("SELECT total_visit_count AS n FROM public.doctors WHERE id = $1", [h.ent[key]]);
  const targetStatus = async (targetId: string) =>
    (await owner<{ s: string }>("SELECT status::text AS s FROM public.route_stop_targets WHERE id = $1", [targetId]))[0]!.s;
  const stopCount = (routeKey: string) => num("SELECT count(*) AS n FROM public.route_plan_stops WHERE route_plan_id = $1", [h.route[routeKey]]);
  const redAlerts = () => num("SELECT count(*) AS n FROM public.field_alerts WHERE alert_type = 'RED_ALERT' AND subject_user_id = $1", [h.uid("MR1")]);
  const planOf = async (routeKey: string) =>
    (await owner<{ route_ended_at: Date | null; eod_note: string | null }>("SELECT route_ended_at, eod_note FROM public.route_plans WHERE id = $1", [h.route[routeKey]]))[0]!;

  const adHocItem = (routeKey: string, targets: Json[], ids: { stopId?: string; clientUuid?: string } = {}): Json => ({
    client_uuid: ids.clientUuid ?? randomUUID(),
    event_type: "AD_HOC_STOP_ADDED",
    occurred_at: iso(-30),
    payload: {
      route_plan_id: h.route[routeKey],
      route_plan_stop_id: ids.stopId ?? randomUUID(),
      targets: targets.map((t) => ({ route_stop_target_id: randomUUID(), ...t })),
    },
  });
  const routeEndedItem = (routeKey: string, note: string): Json => ({
    client_uuid: randomUUID(),
    event_type: "ROUTE_ENDED",
    occurred_at: iso(-5),
    payload: { route_plan_id: h.route[routeKey], eod_note: note },
  });

  before(async () => {
    h = await createFieldHarness();
    h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
  });
  after(async () => {
    await h.close();
  });

  it("migration 0017 applies and the boot check (with its revisit / eod_note assertions) passes", async () => {
    await bootCheck({ db: h.database.db });
    const [col] = await owner<{ nullable: string }>(
      "SELECT is_nullable AS nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'route_plans' AND column_name = 'eod_note'",
    );
    assert.equal(col?.nullable, "YES");
  });

  describe("AD_HOC_STOP_ADDED (sync batch)", () => {
    it("adds an ACTIVE in-Area doctor with the device's stop / target ids, idempotently, flagged MR_AD_HOC for the ASM", async () => {
      const before = await stopCount("MR1_TODAY");
      const stopId = randomUUID();
      const item = adHocItem("MR1_TODAY", [{ target_type: "DOCTOR", doctor_id: h.ent.Adok }], { stopId });
      const targetId = item.payload.targets[0].route_stop_target_id as string;
      accepted((await h.sync("MR1", [item]))[0]!);

      const [stop] = await owner<{ origin: string; deviation_status: string; client_uuid: string; sequence: number }>(
        "SELECT origin::text, deviation_status::text, client_uuid, sequence FROM public.route_plan_stops WHERE id = $1",
        [stopId],
      );
      assert.deepEqual(stop, { origin: "MR_AD_HOC", deviation_status: "UNAPPROVED_DEVIATION", client_uuid: item.client_uuid, sequence: before + 1 });
      assert.equal(await targetStatus(targetId), "PLANNED");
      assert.equal(await num("SELECT count(*) AS n FROM public.questionnaire_instances WHERE route_plan_stop_id = $1", [stopId]), 1);

      accepted((await h.sync("MR1", [item]))[0]!);
      assert.equal(await stopCount("MR1_TODAY"), before + 1, "a replay never creates a second stop");

      const { route } = h.ok(await h.call("ASM1", "GET", `/api/routes/${h.route.MR1_TODAY}`));
      const seen = (route.stops as Json[]).find((s) => s.id === stopId);
      assert.equal(seen?.origin, "MR_AD_HOC");
      assert.equal(seen?.targets[0].id, targetId);
    });

    it("refuses PENDING_APPROVAL, out-of-Area and already-on-route entities without writing a stop", async () => {
      const before = await stopCount("MR1_TODAY");
      const results = await h.sync("MR1", [
        adHocItem("MR1_TODAY", [{ target_type: "DOCTOR", doctor_id: h.ent.Dpend }]),
        adHocItem("MR1_TODAY", [{ target_type: "DOCTOR", doctor_id: h.ent.Do2 }]),
        adHocItem("MR1_TODAY", [{ target_type: "DOCTOR", doctor_id: h.ent.Gon20 }]),
        adHocItem("MR1_TODAY", [{ target_type: "DOCTOR", doctor_id: h.ent.Adok }]),
        adHocItem("MR2_TODAY", [{ target_type: "DOCTOR", doctor_id: h.ent.Adlate }]),
      ]);
      rejected(results[0]!, "TARGET_NOT_ACTIVE");
      rejected(results[1]!, "TARGET_NOT_IN_MR_AREA");
      rejected(results[2]!, "TARGET_ALREADY_ON_ROUTE");
      rejected(results[3]!, "TARGET_ALREADY_ON_ROUTE");
      rejected(results[4]!, "NOT_FOUND");
      assert.equal(await stopCount("MR1_TODAY"), before);
    });

    it("an offline visit queued right after the ad-hoc stop references its device target id in the same batch", async () => {
      const item = adHocItem("MR1_TODAY", [{ target_type: "DOCTOR", doctor_id: h.ent.Adlate }]);
      const targetId = item.payload.targets[0].route_stop_target_id as string;
      const visit = visitItem(targetId);
      (await h.sync("MR1", [item, visit])).forEach(accepted);
      assert.equal(await targetStatus(targetId), "ON_SITE");
      const [row] = await owner<{ deviation_status: string }>("SELECT deviation_status::text FROM public.visits WHERE client_uuid = $1", [visit.client_uuid]);
      assert.equal(row?.deviation_status, "UNAPPROVED_DEVIATION");
      assert.equal(await docCount("Adlate"), 0, "an ad-hoc visit counts only once the ASM approves");
    });
  });

  describe("revisiting an MR_DIVERTED target", () => {
    it("ON_SITE replaces the divert in place, counts once, and every other outcome stays final", async () => {
      const target = await h.targetOf("MR1_TODAY", "Sdiv");
      const divert = closingItem("MR_DIVERTED", target, { divert_reason: "Clinic shut at 11" });
      accepted((await h.sync("MR1", [divert]))[0]!);
      assert.equal(await targetStatus(target), "MR_DIVERTED");
      const [diverted] = await owner<{ id: string }>("SELECT id FROM public.visits WHERE route_stop_target_id = $1", [target]);

      const revisit = visitItem(target);
      accepted((await h.sync("MR1", [revisit]))[0]!);
      const rows = await owner<{ id: string; status: string; client_uuid: string; divert_reason: string; met: boolean }>(
        "SELECT id, status::text, client_uuid, divert_reason, met FROM public.visits WHERE route_stop_target_id = $1",
        [target],
      );
      assert.equal(rows.length, 1, "visits.route_stop_target_id stays unique");
      assert.deepEqual(rows[0], { id: diverted!.id, status: "ON_SITE", client_uuid: revisit.client_uuid, divert_reason: "Clinic shut at 11", met: true });
      assert.equal(await targetStatus(target), "ON_SITE");
      assert.equal(await docCount("Sdiv"), 1);

      accepted((await h.sync("MR1", [revisit]))[0]!);
      assert.equal(await docCount("Sdiv"), 1, "a replayed revisit never double counts");
      rejected((await h.sync("MR1", [visitItem(target)]))[0]!, "TARGET_ALREADY_CLOSED");
      rejected((await h.sync("MR1", [closingItem("MR_DIVERTED", target)]))[0]!, "TARGET_ALREADY_CLOSED");
    });

    it("DID_NOT_MEET replaces the divert and keeps total_visit_count frozen; a second divert of a diverted target is refused", async () => {
      const target = await h.targetOf("MR1_TODAY", "Eod1");
      accepted((await h.sync("MR1", [closingItem("MR_DIVERTED", target)]))[0]!);
      rejected((await h.sync("MR1", [closingItem("MR_DIVERTED", target)]))[0]!, "TARGET_ALREADY_CLOSED");
      accepted((await h.sync("MR1", [visitItem(target, { status: "DID_NOT_MEET", met: false, did_not_meet_reason: "Doctor in surgery" })]))[0]!);
      assert.equal(await targetStatus(target), "DID_NOT_MEET");
      assert.equal(await docCount("Eod1"), 0);
    });

    it("the database lets the MR revise only their own MR_DIVERTED row, and only its outcome columns", async () => {
      const finished = await h.targetOf("MR1_TODAY", "Sdiv");
      const { rowCount } = await h.as("MR1", (c) => c.query("UPDATE public.visits SET did_not_meet_reason = 'x' WHERE route_stop_target_id = $1", [finished]));
      assert.equal(rowCount, 0, "an ON_SITE visit is invisible to the revisit policy");

      const open = await h.targetOf("MR1_TODAY", "Eod2");
      accepted((await h.sync("MR1", [closingItem("MR_DIVERTED", open)]))[0]!);
      await h.dbRejects(
        h.as("MR1", (c) => c.query("UPDATE public.visits SET divert_reason = 'rewritten' WHERE route_stop_target_id = $1", [open])),
        "42501",
        /permission denied/,
      );
      await h.dbRejects(
        h.as("MR1", (c) => c.query("UPDATE public.visits SET status = 'EOD_AUTO_DIVERT' WHERE route_stop_target_id = $1", [open])),
        "42501",
        /row-level security|VISIT_NOT_REVISITABLE/,
      );
      const { rowCount: other } = await h.as("MR2", (c) => c.query("UPDATE public.visits SET status = 'ON_SITE', met = true WHERE route_stop_target_id = $1", [open]));
      assert.equal(other, 0, "another MR never sees the row");
      assert.equal(await targetStatus(open), "MR_DIVERTED");
    });
  });

  describe("ROUTE_ENDED with the mandatory End Route note", () => {
    it("rejects a note under 5 characters after trimming and leaves the route open", async () => {
      const results = await h.sync("MR1", [routeEndedItem("MR1_TODAY", "abcd"), routeEndedItem("MR1_TODAY", "   ab  "), routeEndedItem("MR1_TODAY", "")]);
      results.forEach((r) => rejected(r, "VALIDATION_FAILED"));
      assert.deepEqual(await planOf("MR1_TODAY"), { route_ended_at: null, eod_note: null });
      h.fails(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/end`, { eod_note: "  ab " }), 400, "VALIDATION_ERROR");
      h.fails(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/end`, {}), 400, "VALIDATION_ERROR");
    });

    it("stores the trimmed note, closes only PLANNED targets as EOD_AUTO_DIVERT (MR_DIVERTED kept), raises no Red Alert, and the ASM sees the note", async () => {
      const reds = await redAlerts();
      const diverted = await h.targetOf("MR1_TODAY", "Eod2");
      const planned = await h.targetOf("MR1_TODAY", "Gfar");
      const item = routeEndedItem("MR1_TODAY", "  Covered Jayanagar; Dr. Sdiv wants samples next week.  ");
      accepted((await h.sync("MR1", [item]))[0]!);

      const plan = await planOf("MR1_TODAY");
      assert.ok(plan.route_ended_at);
      assert.equal(plan.eod_note, "Covered Jayanagar; Dr. Sdiv wants samples next week.");
      assert.equal(await targetStatus(diverted), "MR_DIVERTED");
      assert.equal(await targetStatus(planned), "EOD_AUTO_DIVERT");
      assert.equal(await num("SELECT count(*) AS n FROM public.route_stop_targets t JOIN public.route_plan_stops s ON s.id = t.route_plan_stop_id WHERE s.route_plan_id = $1 AND t.status = 'PLANNED'", [h.route.MR1_TODAY]), 0);
      assert.equal(await redAlerts(), reds);

      const { route } = h.ok(await h.call("ASM1", "GET", `/api/routes/${h.route.MR1_TODAY}`));
      assert.equal(route.eod_note, "Covered Jayanagar; Dr. Sdiv wants samples next week.");
      const rest = h.ok(await h.call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/end`, { eod_note: "A different note entirely" }));
      assert.equal(rest.eod_note, "Covered Jayanagar; Dr. Sdiv wants samples next week.", "the note is one-way");
      assert.equal(rest.summary.mr_diverted, 1);

      accepted((await h.sync("MR1", [item]))[0]!);
      accepted((await h.sync("MR1", [closingItem("EOD_AUTO_DIVERT", diverted)]))[0]!);
      assert.equal(await targetStatus(diverted), "MR_DIVERTED", "a late EOD sweep never overwrites a divert");
      await h.dbRejects(
        h.as("MR1", (c) => c.query("UPDATE public.route_plans SET eod_note = 'Rewritten note' WHERE id = $1", [h.route.MR1_TODAY])),
        "42501",
        "ROUTE_LIFECYCLE_LOCKED",
      );
    });

    it("the 11:30 PM IST auto-close still ends a forgotten route with eod_note = NULL; a late ROUTE_ENDED then fills the note once", async () => {
      h.ok(await h.call("MR3", "POST", `/api/routes/${h.route.MR3_TODAY}/start`, {}));
      await owner("SELECT app_private.auto_close_eod_routes($1::timestamptz)", [new Date(routeAutoCloseMs(h.today)).toISOString()]);
      const closed = await planOf("MR3_TODAY");
      assert.ok(closed.route_ended_at);
      assert.equal(closed.eod_note, null);

      await assert.rejects(owner("UPDATE public.route_plans SET eod_note = 'abc' WHERE id = $1", [h.route.MR3_TODAY]), /route_plans_eod_note_length/);
      await assert.rejects(owner("UPDATE public.route_plans SET eod_note = 'A note before ending' WHERE id = $1", [h.route.MR2_TODAY]), /route_plans_eod_note_needs_end/);

      accepted((await h.sync("MR3", [routeEndedItem("MR3_TODAY", "Phone died before End Route.")]))[0]!);
      const late = await planOf("MR3_TODAY");
      assert.equal(late.route_ended_at?.getTime(), closed.route_ended_at.getTime());
      assert.equal(late.eod_note, "Phone died before End Route.");
    });
  });
});
