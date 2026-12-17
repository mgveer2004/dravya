import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveHeroModel } from "../src/features/home/hero-model";
import { applyTrackerResolutions } from "../src/home/live-progress";
import { resolveMrHomeState, stopProgressLabel, visitCountsComplete, visitCountsDiverted } from "../src/home/mr-home-state";
import { payload, plan, stop, target, TODAY } from "./support/home-fixtures";

const resolve = (p: ReturnType<typeof payload>) => resolveMrHomeState({ isBenched: false, payload: p, todayIst: TODAY });

/** The device route: 6 doctors on 5 stops (two share the stop-4 gate) + 1 linked chemist = 7 stops. */
function deviceRoute(statuses: Partial<Record<"ananya" | "vikram" | "nair" | "iyer" | "menon" | "karthik", string>> = {}) {
  const t = (name: string, key: keyof typeof statuses) => target({ name, status: statuses[key] ?? "PLANNED" });
  return [
    stop(1, [t("Dr. Ananya", "ananya")]),
    stop(2, [t("Dr. Vikram Rao", "vikram"), target({ kind: "CHEMIST", name: "Lakshmi Medicals", is_linked_chemist: true })]),
    stop(3, [t("Dr. Meera Nair", "nair")]),
    stop(4, [t("Dr. Meera Iyer", "iyer"), t("Dr. Arjun Menon", "menon")]),
    stop(5, [t("Dr. Karthik", "karthik")]),
  ];
}

const routeOf = (state: ReturnType<typeof resolve>) => {
  assert.equal(state.kind, "ROUTE");
  if (state.kind !== "ROUTE") throw new Error("not a route");
  return state;
};

describe("stop numbers on Today's Summary / Stop List", () => {
  it("two doctors on one gate are numbered 1–6, never 1, 2, 3, 4, 4, 5", () => {
    const state = routeOf(resolve(payload([plan(deviceRoute())])));
    assert.deepEqual(state.stops.map((row) => row.sequence), [1, 2, 3, 4, 4, 5], "the shared stop sequence is still carried");
    assert.deepEqual(state.stops.map((row) => row.number), [1, 2, 3, 4, 5, 6]);
  });

  it("an ad-hoc stop continues the numbering without a gap or repeat", () => {
    const adHoc = stop(6, [target({ name: "Dr. Walk-in" })], { origin: "MR_AD_HOC", deviation_status: "UNAPPROVED_DEVIATION" });
    const state = routeOf(resolve(payload([plan([...deviceRoute(), adHoc])])));
    const numbers = state.stops.map((row) => row.number);
    assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(new Set(numbers).size, numbers.length);
    assert.equal(state.totalStops, 7, "an unapproved ad-hoc stop still never inflates the total");
  });

  it("numbers follow route order even when the bundle lists stops out of order", () => {
    const [a, b, c, d, e] = deviceRoute();
    const state = routeOf(resolve(payload([plan([e!, c!, a!, d!, b!])])));
    assert.deepEqual(state.stops.map((row) => row.entityName), ["Dr. Ananya", "Dr. Vikram Rao", "Dr. Meera Nair", "Dr. Meera Iyer", "Dr. Arjun Menon", "Dr. Karthik"]);
    assert.deepEqual(state.stops.map((row) => row.number), [1, 2, 3, 4, 5, 6]);
  });
});

describe("diverted stops are never completed", () => {
  const ended = { route_started_at: "2026-12-07T03:00:00.000Z", route_ended_at: "2026-12-07T10:00:00.000Z" };

  it("classifies target outcomes", () => {
    assert.equal(visitCountsComplete("ON_SITE", "COMPLETED"), true);
    assert.equal(visitCountsComplete("SUBMITTED_VIA_WATERMARK", "COMPLETED"), true);
    assert.equal(visitCountsComplete("DID_NOT_MEET", "COMPLETED"), true);
    assert.equal(visitCountsComplete("MR_DIVERTED", "MR_DIVERTED"), false);
    assert.equal(visitCountsComplete("LEFT_WITHOUT_SUBMIT", "COMPLETED"), false, "auto-diverted after leaving the doorstep");
    assert.equal(visitCountsComplete("EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT"), false);
    assert.equal(visitCountsDiverted("MR_DIVERTED", "MR_DIVERTED"), true);
    assert.equal(visitCountsDiverted("LEFT_WITHOUT_SUBMIT", "COMPLETED"), true);
    assert.equal(visitCountsDiverted("EOD_AUTO_DIVERT", "EOD_AUTO_DIVERT"), false, "an end-of-day close is not a divert");
    assert.equal(visitCountsDiverted("ON_SITE", "COMPLETED"), false);
  });

  it("device repro: 0 visits + 1 auto-diverted stop reads 0 of 7 · 1 diverted, not 1 of 7", () => {
    const state = routeOf(resolve(payload([plan(deviceRoute({ ananya: "LEFT_WITHOUT_SUBMIT" }), ended)])));
    assert.equal(state.completedStops, 0);
    assert.equal(state.divertedStops, 1);
    assert.equal(state.progress, 0);
    const hero = resolveHeroModel({ home: state, hydrating: false });
    assert.equal(hero.kind === "ACTIVE" && hero.subtitle, "0 of 7 stops completed · 1 diverted");
  });

  it("the same via the on-phone tracker overlay before the bundle is refreshed", () => {
    const stops = deviceRoute();
    const route = plan(stops);
    const ananya = stops[0]!.targets[0]!;
    const overlaid = applyTrackerResolutions(payload([route]), {
      routePlanId: route.id,
      status: "ENDED",
      startedAtMs: Date.parse("2026-12-07T03:00:00.000Z"),
      endedAtMs: Date.parse("2026-12-07T10:00:00.000Z"),
      stops: [{ isAdHoc: false, entities: [{ entityId: ananya.id, outcome: "LEFT_WITHOUT_SUBMIT" }] }],
    });
    const state = routeOf(resolve(overlaid!));
    assert.equal(state.completedStops, 0);
    assert.equal(state.divertedStops, 1);
  });

  it("a formal divert and a visit: 1 of 7 · 1 diverted", () => {
    const state = routeOf(resolve(payload([plan(deviceRoute({ ananya: "ON_SITE", vikram: "MR_DIVERTED" }), ended)])));
    assert.equal(state.completedStops, 1);
    assert.equal(state.divertedStops, 1);
    assert.equal(stopProgressLabel(state.completedStops, state.totalStops, state.divertedStops), "1 of 7 stops completed · 1 diverted");
  });

  it("the label drops the diverted part when there is none and handles one stop", () => {
    assert.equal(stopProgressLabel(2, 7), "2 of 7 stops completed");
    assert.equal(stopProgressLabel(0, 1, 0), "0 of 1 stop completed");
  });
});
