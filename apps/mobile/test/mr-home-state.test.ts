import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveMrHomeState, resolveMrKpi, resolvePrefetchStrip, resolveRouteStatus, NEXT_UP_COUNT } from "../src/home/mr-home-state";
import type { PrefetchResult } from "../src/sync/morning-prefetch";
import { resolveSyncPill } from "../src/home/sync-pill";
import { resolveTerritoryLabel } from "../src/home/territory-label";
import { detail, payload, plan, stop, target, TODAY } from "./support/home-fixtures";

const resolve = (p: ReturnType<typeof payload> | null, isBenched = false, todayIst = TODAY) => resolveMrHomeState({ isBenched, payload: p, todayIst });

describe("resolveMrHomeState", () => {
  it("BENCHED wins over everything, even a published route in the cache", () => {
    const withRoute = payload([plan([stop(1, [target()])])]);
    assert.deepEqual(resolve(withRoute, true), { kind: "BENCHED" });
    assert.deepEqual(resolve(null, true), { kind: "BENCHED" });
  });

  it("NO_ROUTE / NOT_DOWNLOADED when there is no bundle for today", () => {
    assert.deepEqual(resolve(null), { kind: "NO_ROUTE", reason: "NOT_DOWNLOADED", dayType: null });
    assert.deepEqual(resolve(payload([], { ist_date: "2026-12-06" })), { kind: "NO_ROUTE", reason: "NOT_DOWNLOADED", dayType: null });
  });

  it("NO_ROUTE / NONE_SCHEDULED when today has no published plan (drafts do not count)", () => {
    assert.deepEqual(resolve(payload([])), { kind: "NO_ROUTE", reason: "NONE_SCHEDULED", dayType: null });
    assert.deepEqual(resolve(payload([plan([stop(1, [target()])], { status: "DRAFT" })])), { kind: "NO_ROUTE", reason: "NONE_SCHEDULED", dayType: null });
  });

  it("NO_ROUTE / OFF_DAY for LEAVE, HOLIDAY and TRAINING, and EMPTY for a workday with no stops", () => {
    assert.deepEqual(resolve(payload([plan([], { day_type: "LEAVE" })])), { kind: "NO_ROUTE", reason: "OFF_DAY", dayType: "LEAVE" });
    assert.deepEqual(resolve(payload([plan([], { day_type: "HOLIDAY" })])), { kind: "NO_ROUTE", reason: "OFF_DAY", dayType: "HOLIDAY" });
    assert.deepEqual(resolve(payload([plan([], { day_type: "WORKDAY" })])), { kind: "NO_ROUTE", reason: "EMPTY", dayType: "WORKDAY" });
  });

  it("PLANNED: nothing started yet, 0 of N completed", () => {
    const state = resolve(payload([plan([stop(1, [target()]), stop(2, [target({ kind: "CHEMIST" })])])]));
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;
    assert.equal(state.status, "PLANNED");
    assert.equal(state.totalStops, 2);
    assert.equal(state.completedStops, 0);
    assert.equal(state.progress, 0);
    assert.equal(state.istDate, TODAY);
  });

  it("IN_PROGRESS once route_started_at is set; progress counts COMPLETED stops", () => {
    const stops = [stop(1, [target()], { status: "COMPLETED" }), stop(2, [target()]), stop(3, [target()]), stop(4, [target()], { status: "MR_DIVERTED" })];
    const state = resolve(payload([plan(stops, { route_started_at: "2026-12-07T03:00:00.000Z" })]));
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;
    assert.equal(state.status, "IN_PROGRESS");
    assert.equal(state.completedStops, 1);
    assert.equal(state.totalStops, 4);
    assert.equal(state.progress, 0.25);
    // A diverted stop is closed, not completed, and does not appear in Next Up.
    assert.deepEqual(state.nextUp.map((s) => s.sequence), [2, 3]);
  });

  it("COMPLETED once route_ended_at is set, and Next Up shows the first 3 stops instead", () => {
    const stops = [1, 2, 3, 4, 5].map((n) => stop(n, [target()], { status: "COMPLETED" }));
    const state = resolve(payload([plan(stops, { route_started_at: "2026-12-07T03:00:00.000Z", route_ended_at: "2026-12-07T10:00:00.000Z" })]));
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;
    assert.equal(state.status, "COMPLETED");
    assert.equal(state.progress, 1);
    assert.deepEqual(state.nextUp.map((s) => s.sequence), [1, 2, 3]);
  });

  it(`Next Up is the first ${NEXT_UP_COUNT} incomplete stops in sequence order`, () => {
    const stops = [
      stop(5, [target()]),
      stop(1, [target()], { status: "COMPLETED" }),
      stop(3, [target()]),
      stop(2, [target()], { status: "COMPLETED" }),
      stop(4, [target()]),
      stop(6, [target()]),
    ];
    const state = resolve(payload([plan(stops, { route_started_at: "2026-12-07T03:00:00.000Z" })]));
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;
    assert.equal(state.nextUp.length, NEXT_UP_COUNT);
    assert.deepEqual(state.nextUp.map((s) => s.sequence), [3, 4, 5]);
    assert.deepEqual(state.stops.map((s) => s.sequence), [1, 2, 3, 4, 5, 6]);
  });

  it("breakdown chips count doctors, standalone chemists and linked chemists separately", () => {
    const stops = [
      stop(1, [target({ kind: "DOCTOR" }), target({ kind: "CHEMIST", is_linked_chemist: true })]),
      stop(2, [target({ kind: "DOCTOR" })]),
      stop(3, [target({ kind: "CHEMIST" })]),
      stop(4, [target({ kind: "CHEMIST" }), target({ kind: "CHEMIST", is_linked_chemist: true })]),
    ];
    const state = resolve(payload([plan(stops)]));
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;
    assert.equal(state.doctorCount, 2);
    assert.equal(state.chemistCount, 2);
    assert.equal(state.linkedChemistCount, 2);
    assert.equal(state.stops[0]?.linkedChemistCount, 1);
  });

  it("unapproved MR ad-hoc stops never inflate the progress total", () => {
    const stops = [stop(1, [target()], { status: "COMPLETED" }), stop(2, [target()], { origin: "MR_AD_HOC", status: "COMPLETED" }), stop(3, [target()])];
    const state = resolve(payload([plan(stops)]));
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;
    assert.equal(state.totalStops, 2);
    assert.equal(state.completedStops, 1);
    assert.equal(state.stops.find((s) => s.sequence === 2)?.adHoc, true);
  });

  it("stop views carry the entity name, type, chemist NEW / EXISTING badge and micro-area", () => {
    const doctor = target({ kind: "DOCTOR", name: "Dr. Iyer" });
    const chemist = target({ kind: "CHEMIST", name: "Wellness Chemist" });
    const state = resolve(
      payload([plan([stop(1, [doctor]), stop(2, [chemist])])], {
        entity_details: {
          [doctor.doctor_id as string]: detail({ micro_area_name: "Versova" }),
          [chemist.chemist_id as string]: detail({ micro_area_name: "Lokhandwala", customer_status: "EXISTING" }),
        },
      }),
    );
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;
    assert.deepEqual(
      state.nextUp.map((s) => [s.entityName, s.entityType, s.customerStatus, s.microAreaName]),
      [
        ["Dr. Iyer", "DOCTOR", null, "Versova"],
        ["Wellness Chemist", "CHEMIST", "EXISTING", "Lokhandwala"],
      ],
    );
    // Without a successful lookup the badge and micro-area are simply absent.
    const sparse = resolve(payload([plan([stop(1, [chemist])])]));
    if (sparse.kind === "ROUTE") {
      assert.equal(sparse.stops[0]?.customerStatus, null);
      assert.equal(sparse.stops[0]?.microAreaName, null);
    }
  });

  it("labels the route with the assigned Area (+N for several)", () => {
    const base = payload([plan([stop(1, [target()])])]);
    const one = resolve(base);
    assert.equal(one.kind === "ROUTE" ? one.areaLabel : null, "Andheri West");
    const two = resolve({ ...base, territory: base.territory ? { ...base.territory, areas: [...base.territory.areas, ...base.territory.areas.map((a) => ({ ...a, name: "Bandra" }))] } : null });
    assert.equal(two.kind === "ROUTE" ? two.areaLabel : null, "Andheri West +1");
  });
});

describe("resolveRouteStatus", () => {
  it("prefers ended over started over planned", () => {
    assert.equal(resolveRouteStatus({ route_started_at: null, route_ended_at: null }), "PLANNED");
    assert.equal(resolveRouteStatus({ route_started_at: "x", route_ended_at: null }), "IN_PROGRESS");
    assert.equal(resolveRouteStatus({ route_started_at: "x", route_ended_at: "y" }), "COMPLETED");
  });
});

const prefetchResult = (overrides: Partial<PrefetchResult>): PrefetchResult => ({
  status: "SYNCED_TODAY",
  istDate: TODAY,
  payload: payload([]),
  fetchedAt: "2026-12-07T02:44:00.000Z",
  source: "NETWORK",
  ...overrides,
});

describe("resolvePrefetchStrip", () => {
  it("synced today", () => {
    assert.deepEqual(resolvePrefetchStrip(prefetchResult({}), true), { kind: "SYNCED", timeLabel: "8:14 AM", message: "Offline Route Ready • Synced 8:14 AM" });
  });

  it("offline with today's cache (either the engine fell back or the device is offline)", () => {
    const expected = { kind: "OFFLINE_CACHED", timeLabel: "8:14 AM", message: "Offline Mode • Using 8:14 AM Route Bundle" };
    assert.deepEqual(resolvePrefetchStrip(prefetchResult({ status: "CACHED_OFFLINE", source: "CACHE" }), true), expected);
    assert.deepEqual(resolvePrefetchStrip(prefetchResult({ source: "CACHE" }), false), expected);
  });

  it("not downloaded yet / still checking", () => {
    assert.deepEqual(resolvePrefetchStrip(prefetchResult({ status: "NOT_DOWNLOADED", payload: null, fetchedAt: null, source: "NONE" }), true), {
      kind: "NOT_DOWNLOADED",
      message: "Today's route isn't cached offline yet",
    });
    assert.deepEqual(resolvePrefetchStrip(null, true), { kind: "CHECKING" });
  });
});

describe("resolveMrKpi", () => {
  const snapshot = { ist_date: TODAY, today_planned: 8, today_completed: 3, mtd_visits: 90, mtd_did_not_meet: 10 };

  it("shows today's numbers and the MTD met rate", () => {
    assert.deepEqual(resolveMrKpi(snapshot, TODAY), { todayDone: 3, todayPlanned: 8, mtdVisits: 90, metRate: 90, stale: false });
  });

  it("never shows yesterday's 'Today' as current, but keeps this month's MTD", () => {
    const view = resolveMrKpi({ ...snapshot, ist_date: "2026-12-06" }, TODAY);
    assert.equal(view.todayDone, null);
    assert.equal(view.todayPlanned, null);
    assert.equal(view.mtdVisits, 90);
    assert.equal(view.stale, true);
  });

  it("drops last month's MTD and handles no snapshot", () => {
    const view = resolveMrKpi({ ...snapshot, ist_date: "2026-11-30" }, TODAY);
    assert.equal(view.mtdVisits, null);
    assert.equal(view.metRate, null);
    assert.deepEqual(resolveMrKpi(null, TODAY), { todayDone: null, todayPlanned: null, mtdVisits: null, metRate: null, stale: false });
  });

  it("a met rate needs closed visits", () => {
    assert.equal(resolveMrKpi({ ...snapshot, mtd_visits: 0, mtd_did_not_meet: 0 }, TODAY).metRate, null);
  });
});

describe("header helpers", () => {
  it("sync pill: offline beats pending beats synced", () => {
    assert.deepEqual(resolveSyncPill(0, true), { label: "Synced ✓", tone: "success", icon: "checkmark-circle-outline" });
    assert.equal(resolveSyncPill(3, true).label, "3 Pending");
    assert.equal(resolveSyncPill(3, true).tone, "warning");
    assert.equal(resolveSyncPill(3, false).label, "Offline");
    assert.equal(resolveSyncPill(0, false).tone, "slate");
    assert.equal(resolveSyncPill(0, true, 1).label, "Sync failed");
    assert.equal(resolveSyncPill(0, true, 2).label, "Sync failed · 2");
  });

  it("territory pill: benched, area with micro-areas, zone for ASM", () => {
    const territory = payload([]).territory;
    const bootstrap = (benched: boolean) => ({ territory: { is_benched: benched, areas: [], zone_count: 2 } }) as never;
    assert.equal(resolveTerritoryLabel("MR", bootstrap(true), null), "Benched • No Area");
    assert.equal(resolveTerritoryLabel("MR", bootstrap(false), territory), "Andheri West • 2 Micro-Areas");
    assert.equal(resolveTerritoryLabel("ASM", bootstrap(false), null), "2 Zones");
  });
});
