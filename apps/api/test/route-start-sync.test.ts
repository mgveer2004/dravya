import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import {
  answersFor,
  closingItem,
  createFieldHarness,
  iso,
  PIN,
  pingItem,
  visitItem,
  type Harness,
  type Json,
} from "./support/field-harness.ts";

const EOD_NOTE = "Covered the planned clinics today.";

/**
 * Offline Start Route, a doctor visit, a chemist check and End Route can land in one batch in any order.
 * The server applies ROUTE_START first, so nothing comes back ROUTE_NOT_STARTED. A second ROUTE_START is success.
 */
describe("ROUTE_START sync ordering and idempotency", () => {
  let h: Harness;
  before(async () => {
    h = await createFieldHarness();
  });
  after(async () => {
    await h.close();
  });

  const routeId = (key: string): string => {
    const id = h.route[key];
    assert.ok(id, key);
    return id;
  };
  const accepted = (result: Json) => assert.equal(result.status, "ACCEPTED", JSON.stringify(result));
  const rejected = (result: Json, code: string) => {
    assert.equal(result.status, "REJECTED", JSON.stringify(result));
    assert.equal(result.error_code, code);
    assert.equal(result.retryable, false);
  };
  const statusOf = async (routeKey: string, entityKey: string) =>
    (
      await h.owner<{ s: string }>("SELECT status::text AS s FROM public.route_stop_targets WHERE id = $1", [
        await h.targetOf(routeKey, entityKey),
      ])
    )[0]!.s;
  const stamps = async (routeId: string) =>
    (
      await h.owner<{ route_started_at: Date | string; route_ended_at: Date | string | null }>(
        "SELECT route_started_at, route_ended_at FROM public.route_plans WHERE id = $1",
        [routeId],
      )
    )[0]!;
  const at = (value: Date | string | null) => (value instanceof Date ? value.getTime() : value === null ? null : Date.parse(value));

  const routeStart = (routeId: string, startedAt: string, withFix: boolean): Json => ({
    client_uuid: randomUUID(),
    event_type: "ROUTE_START",
    occurred_at: startedAt,
    payload: {
      route_plan_id: routeId,
      started_at: startedAt,
      platform: "ANDROID",
      ...(withFix ? { start_fix: { latitude: PIN.lat, longitude: PIN.lon, accuracy_meters: 8 } } : {}),
    },
  });

  it("accepts End Route, chemist check, ping, doctor visit and Start Route in one batch with zero ROUTE_NOT_STARTED", async () => {
    const startedAt = iso(-180);
    const doctor = visitItem(await h.targetOf("MR1_TODAY", "Dlinked"), { answers: answersFor("D", 1, 0) });
    const chemist = visitItem(await h.targetOf("MR1_TODAY", "Chon"), { answers: answersFor("C", 1, 0) });
    const end: Json = {
      client_uuid: randomUUID(),
      event_type: "ROUTE_ENDED",
      occurred_at: iso(-5),
      payload: { route_plan_id: routeId("MR1_TODAY"), eod_note: EOD_NOTE },
    };
    const start = routeStart(routeId("MR1_TODAY"), startedAt, true);
    const items = [end, chemist, pingItem(-30), doctor, start];

    const results = await h.sync("MR1", items);
    for (const result of results) accepted(result);
    assert.equal(results.some((result) => result.error_code === "ROUTE_NOT_STARTED"), false);
    assert.equal(await statusOf("MR1_TODAY", "Dlinked"), "ON_SITE");
    assert.equal(await statusOf("MR1_TODAY", "Chon"), "ON_SITE");

    const plan = await stamps(routeId("MR1_TODAY"));
    assert.ok(Math.abs((at(plan.route_started_at) ?? 0) - Date.parse(startedAt)) < 2000);
    assert.ok(plan.route_ended_at !== null);

    const replayAt = iso(-400);
    const before = at(plan.route_started_at);
    accepted((await h.sync("MR1", [routeStart(routeId("MR1_TODAY"), replayAt, false)]))[0]!);
    assert.equal(at((await stamps(routeId("MR1_TODAY"))).route_started_at), before);
  });

  it("turns a ROUTE_NOT_STARTED visit into success when the same batch carries ROUTE_START", async () => {
    const visit = visitItem(await h.targetOf("MR2_TODAY", "Do2"));
    rejected((await h.sync("MR2", [visit]))[0]!, "ROUTE_NOT_STARTED");

    const startedAt = iso(-90);
    const results = await h.sync("MR2", [visit, routeStart(routeId("MR2_TODAY"), startedAt, true)]);
    results.forEach(accepted);
    assert.equal(await statusOf("MR2_TODAY", "Do2"), "ON_SITE");
    const plan = await stamps(routeId("MR2_TODAY"));
    assert.ok(Math.abs((at(plan.route_started_at) ?? 0) - Date.parse(startedAt)) < 2000);
  });

  it("accepts ROUTE_START, VISIT_SUBMISSION, EOD_AUTO_DIVERT and ROUTE_ENDED sent in reverse order", async () => {
    const startedAt = iso(-120);
    const targetId = await h.targetOf("MR3_TODAY", "Dj1");
    const start = routeStart(routeId("MR3_TODAY"), startedAt, true);
    const visit = visitItem(targetId);
    const divert = closingItem("EOD_AUTO_DIVERT", targetId);
    const end: Json = {
      client_uuid: randomUUID(),
      event_type: "ROUTE_ENDED",
      occurred_at: iso(-5),
      payload: { route_plan_id: routeId("MR3_TODAY"), eod_note: EOD_NOTE },
    };

    const results = await h.sync("MR3", [end, divert, visit, start]);
    for (const result of results) accepted(result);
    assert.equal(await statusOf("MR3_TODAY", "Dj1"), "ON_SITE");
    const plan = await stamps(routeId("MR3_TODAY"));
    assert.ok(Math.abs((at(plan.route_started_at) ?? 0) - Date.parse(startedAt)) < 2000);
    assert.ok(plan.route_ended_at !== null);
  });
});
