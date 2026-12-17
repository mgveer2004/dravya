import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BREADCRUMB_MOVE_M,
  BREADCRUMB_SLOW_INTERVAL_MS,
  BREADCRUMB_SLOW_MOVE_M,
  BREADCRUMB_STATIONARY_INTERVAL_MS,
  shouldRecordBreadcrumb,
} from "../src/features/tracker/breadcrumbs";
import { BASE, createTrackerSim, doctorAt, north, ofType, T0, typesOf } from "./support/tracker-fixtures";
import { plan, stop } from "./support/home-fixtures";

const at = (meters: number, accuracyM: number, timestampMs: number) => ({ ...north(meters), accuracyM, timestampMs });

describe("shouldRecordBreadcrumb", () => {
  it("always keeps the first fix of the route", () => {
    assert.equal(shouldRecordBreadcrumb(null, at(0, 30, T0)), true);
  });

  it("drops indoor jitter whose error circles overlap", () => {
    const last = at(0, 25, T0);
    assert.equal(shouldRecordBreadcrumb(last, at(22, 25, T0 + 5_000)), false);
    assert.equal(shouldRecordBreadcrumb(last, at(45, 30, T0 + 90_000)), false, "45 m apart but within 25 + 30 m of error");
  });

  it("while moving, keeps a point every 150 m", () => {
    const last = at(0, 6, T0);
    assert.equal(shouldRecordBreadcrumb(last, at(BREADCRUMB_MOVE_M - 1, 6, T0 + 18_000)), false);
    assert.equal(shouldRecordBreadcrumb(last, at(BREADCRUMB_MOVE_M + 0.5, 6, T0 + 18_000)), true);
    assert.equal(shouldRecordBreadcrumb(last, at(100, 6, T0 + 10_000)), false, "100 m in 10 s is not enough");
  });

  it("slow movement keeps a point at 50 m once a minute has passed", () => {
    const last = at(0, 8, T0);
    assert.equal(shouldRecordBreadcrumb(last, at(60, 8, T0 + BREADCRUMB_SLOW_INTERVAL_MS - 1)), false);
    assert.equal(shouldRecordBreadcrumb(last, at(60, 8, T0 + BREADCRUMB_SLOW_INTERVAL_MS)), true);
    assert.equal(shouldRecordBreadcrumb(last, at(BREADCRUMB_SLOW_MOVE_M - 1, 8, T0 + 5 * 60_000)), false);
    assert.equal(shouldRecordBreadcrumb(last, at(BREADCRUMB_SLOW_MOVE_M + 0.5, 8, T0 + 5 * 60_000)), true);
  });

  it("both distances must also beat the combined accuracy", () => {
    assert.equal(shouldRecordBreadcrumb(at(0, 40, T0), at(70, 40, T0 + 90_000)), false);
    assert.equal(shouldRecordBreadcrumb(at(0, 40, T0), at(81, 40, T0 + 90_000)), true);
    assert.equal(shouldRecordBreadcrumb(at(0, 90, T0), at(170, 90, T0 + 10_000)), false);
  });

  it("replaces only a coarse point with a much sharper reading, never on outdoor accuracy flicker", () => {
    assert.equal(shouldRecordBreadcrumb(at(0, 60, T0), at(3, 30, T0 + 5_000)), true);
    assert.equal(shouldRecordBreadcrumb(at(0, 60, T0), at(3, 35, T0 + 5_000)), false);
    assert.equal(shouldRecordBreadcrumb(at(0, 12, T0), at(3, 4, T0 + 5_000)), false);
  });

  it("a resting phone still leaves one point per stationary interval (either clock direction)", () => {
    const last = at(0, 20, T0);
    assert.equal(shouldRecordBreadcrumb(last, at(0, 20, T0 + BREADCRUMB_STATIONARY_INTERVAL_MS - 1)), false);
    assert.equal(shouldRecordBreadcrumb(last, at(0, 20, T0 + BREADCRUMB_STATIONARY_INTERVAL_MS)), true);
    assert.equal(shouldRecordBreadcrumb(last, at(0, 20, T0 - BREADCRUMB_STATIONARY_INTERVAL_MS)), true);
  });
});

describe("breadcrumb throttling in the engine", () => {
  /** The only stop is 50 km south, so neither the ride nor the desk ever reaches it. */
  const routeFarAway = () => plan([stop(1, [doctorAt(north(-50_000))])], { route_started_at: "2026-12-14T03:59:00.000Z" });
  const OUTDOOR_ACCURACY = [5, 8, 4, 12, 6, 9];

  it("device repro: a 35 km offline bike ride with traffic and red lights queues ~230 pings, not ~1,400", (t) => {
    const sim = createTrackerSim(routeFarAway());
    let position = 0;
    let fixes = 0;
    let pings = 0;
    const fix = (seconds: number) => {
      sim.advance(seconds);
      const jitter = ((fixes % 3) - 1) * 2;
      pings += ofType(sim.ping(north(position + jitter), { accuracyM: OUTDOOR_ACCURACY[fixes % OUTDOOR_ACCURACY.length]! }), "LOCATION_PING").length;
      fixes += 1;
    };
    const ride = (meters: number, metersPerFix: number, secondsPerFix: number) => {
      for (let done = 0; done < meters; done += metersPerFix) {
        position += metersPerFix;
        fix(secondsPerFix);
      }
    };
    const redLight = (seconds: number) => {
      for (let waited = 0; waited < seconds; waited += 2) fix(2);
    };

    pings += ofType(sim.ping(north(0), { accuracyM: 6 }), "LOCATION_PING").length;
    for (let leg = 0; leg < 7; leg += 1) {
      ride(4_500, 25, 3);
      ride(500, 5, 3);
      redLight(90);
    }

    assert.ok(Math.abs(position - 35_000) < 1, `rode ${position} m`);
    assert.ok(fixes > 1_500, `the OS delivered ${fixes} fixes`);
    t.diagnostic(`35 km ride: ${fixes} OS fixes -> ${pings} LOCATION_PING rows`);
    assert.ok(pings >= 200 && pings <= 250, `expected ~200–250 breadcrumbs for 35 km, got ${pings}`);
  });

  it("device repro: 3 hours on a desk with 20–60 m indoor jitter every ~5 s still queues ~18 pings", (t) => {
    const sim = createTrackerSim(routeFarAway());
    const jitter = [0, 22, -18, 35, -40, 12, 48, -25, 30, -10];
    const accuracy = [20, 35, 45, 60, 25, 40, 55, 30, 50, 38];
    let pings = 0;
    const fixes = (3 * 60 * 60) / 5;
    for (let i = 0; i < fixes; i += 1) {
      sim.advance(5);
      const offset = jitter[i % jitter.length]!;
      const point = offset >= 0 ? north(offset) : { lat: BASE.lat, lng: BASE.lng + offset / 111_000 };
      pings += ofType(sim.ping(point, { accuracyM: accuracy[i % accuracy.length]! }), "LOCATION_PING").length;
    }
    assert.equal(fixes, 2160);
    t.diagnostic(`3 h desk: ${fixes} OS fixes -> ${pings} LOCATION_PING rows`);
    assert.ok(pings >= 17 && pings <= 20, `expected about one ping per 10 minutes, got ${pings}`);
  });

  it("a car at 50 km/h leaves a point every ~150 m", () => {
    const sim = createTrackerSim(routeFarAway());
    let pings = 0;
    for (let m = 0; m <= 3_060; m += 51) {
      sim.advance(3.6);
      pings += ofType(sim.ping(north(m), { accuracyM: 6 }), "LOCATION_PING").length;
    }
    assert.equal(pings, 21);
  });

  it("walking leaves a point about once a minute", () => {
    const sim = createTrackerSim(routeFarAway());
    let pings = 0;
    for (let s = 0; s <= 600; s += 5) {
      sim.advance(5);
      pings += ofType(sim.ping(north(s * 1.4), { accuracyM: 8 }), "LOCATION_PING").length;
    }
    assert.ok(pings >= 10 && pings <= 12, `got ${pings}`);
  });

  it("thinning never blocks arrival or the doorstep dwell", () => {
    const pin = north(0);
    const sim = createTrackerSim(plan([stop(1, [doctorAt(pin)])], { route_started_at: "2026-12-14T03:59:00.000Z" }));
    assert.deepEqual(typesOf(sim.ping(north(300), { accuracyM: 10 })), ["LOCATION_PING"]);
    sim.advance(5);
    assert.deepEqual(typesOf(sim.ping(north(260), { accuracyM: 10 })), [], "40 m closer is not a new breadcrumb");
    sim.advance(5);
    assert.deepEqual(typesOf(sim.ping(north(5), { accuracyM: 10 })), ["LOCATION_PING", "ARRIVED", "DWELL_STARTED"]);
    sim.advance(5);
    assert.deepEqual(typesOf(sim.ping(north(8), { accuracyM: 10 })), [], "standing at the door adds no rows");
  });
});
