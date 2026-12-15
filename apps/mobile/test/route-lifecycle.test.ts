import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveHeroModel } from "../src/features/home/hero-model";
import { navigationButtonLabel, publishedTrackingSession, resolveRouteEntry, routeCutoffMs, selectDisplayedTracker, sessionSurvivesCutoff } from "../src/features/tracker/route-lifecycle";
import { ROUTE_ALREADY_ENDED_MESSAGE } from "../src/features/tracker/runtime";
import { resolveMrHomeState } from "../src/home/mr-home-state";
import { saveMorningPrefetch } from "../src/storage/home-cache";
import { clearTrackerState, loadTrackerState } from "../src/storage/tracker-state";
import { getCurrentIstDateString } from "../src/utils/ist-date";
import { payload, plan, stop, USER_ID } from "./support/home-fixtures";
import { adHocSubject, AREA_ID, BASE, DAY_NOTE, doctorAt, north, T0 } from "./support/tracker-fixtures";
import { countOf, createFakeClock, createRuntimeHarness, outboxTypes } from "./support/tracker-hardware";

const homeFor = (routePlan: ReturnType<typeof plan>) =>
  resolveMrHomeState({ isBenched: false, payload: payload([routePlan]), todayIst: routePlan.plan_date });

describe("Home and Today's Stop List share one route entry", () => {
  const stops = [stop(1, [doctorAt(BASE)])];

  it("an in-progress bundle with no local session is Resume on both surfaces (Sign Out wiped SQLite)", () => {
    const home = homeFor(plan(stops, { route_started_at: "2026-12-07T03:00:00.000Z" }));
    assert.equal(home.kind === "ROUTE" && home.status, "IN_PROGRESS");
    const entry = resolveRouteEntry(home.kind === "ROUTE" ? home.status : null, null);
    assert.equal(entry, "RESUME");
    assert.equal(navigationButtonLabel(entry), "Resume Navigation");
    const hero = resolveHeroModel({ home, hydrating: false, trackingStatus: null });
    assert.equal(hero.kind === "ACTIVE" && hero.title, "Resume Active Route");
    assert.equal(hero.kind === "ACTIVE" && hero.status, "IN_PROGRESS");
  });

  it("an ended bundle is Today's Summary even if this phone still has a tracking flag", () => {
    const home = homeFor(plan(stops, { route_started_at: "2026-12-07T03:00:00.000Z", route_ended_at: "2026-12-07T10:00:00.000Z" }));
    const entry = resolveRouteEntry(home.kind === "ROUTE" ? home.status : null, "OPEN");
    assert.equal(entry, "SUMMARY");
    const hero = resolveHeroModel({ home, hydrating: false, trackingStatus: "OPEN" });
    assert.equal(hero.kind === "ACTIVE" && hero.title, "View Today's Summary");
    assert.equal(hero.kind === "ACTIVE" && hero.status, "COMPLETED");
  });

  it("a local OPEN session is Resume before the server has the start, and a local ENDED session is the summary", () => {
    const home = homeFor(plan(stops));
    assert.equal(resolveRouteEntry(home.kind === "ROUTE" ? home.status : null, "OPEN"), "RESUME");
    assert.equal(resolveRouteEntry(home.kind === "ROUTE" ? home.status : null, "ENDED"), "SUMMARY");
    assert.equal(navigationButtonLabel("START"), "Start Navigation");
  });
});

describe("cutoff vs the downloaded bundle", () => {
  const morning = T0;
  const cutoff = routeCutoffMs(morning);

  it("keeps an unbundled session at 23:29 IST and drops it at 23:30 IST, while a bundle that still calls it active wins", () => {
    assert.equal(new Date(cutoff).toISOString(), "2026-12-14T18:00:00.000Z");
    assert.equal(sessionSurvivesCutoff({ phase: "UNKNOWN", startedAtMs: morning, nowMs: cutoff - 60_000, planMarkedStarted: false }), true);
    assert.equal(sessionSurvivesCutoff({ phase: "UNKNOWN", startedAtMs: morning, nowMs: cutoff, planMarkedStarted: false }), false);
    assert.equal(sessionSurvivesCutoff({ phase: "ACTIVE", startedAtMs: morning, nowMs: cutoff + 60_000, planMarkedStarted: false }), true);
    assert.equal(sessionSurvivesCutoff({ phase: "ENDED", startedAtMs: morning, nowMs: morning + 60_000, planMarkedStarted: true }), false);
    assert.equal(sessionSurvivesCutoff({ phase: "UNKNOWN", startedAtMs: cutoff + 120_000, nowMs: cutoff + 180_000, planMarkedStarted: false }), true);
  });

  it("treats a previous IST day's session as ended the next morning, even if it started after 23:30 IST or the bundle still says active", () => {
    const late = Date.parse("2026-12-15T18:01:00.000Z");
    const nextMorning = Date.parse("2026-12-16T04:00:00.000Z");
    assert.equal(sessionSurvivesCutoff({ phase: "UNKNOWN", startedAtMs: late, nowMs: nextMorning, planMarkedStarted: false }), false);
    assert.equal(sessionSurvivesCutoff({ phase: "ACTIVE", startedAtMs: late, nowMs: nextMorning, planMarkedStarted: true, routeDate: "2026-12-15" }), false);
    assert.equal(resolveRouteEntry("IN_PROGRESS", "OPEN", { routeDate: "2026-12-15", todayIst: "2026-12-16" }), "SUMMARY");
    const dayStops = [stop(1, [doctorAt(BASE)])];
    const staleHome = resolveMrHomeState({
      isBenched: false,
      payload: payload([plan(dayStops, { plan_date: "2026-12-15", route_started_at: "2026-12-15T04:00:00.000Z" })], { ist_date: "2026-12-15" }),
      todayIst: "2026-12-16",
    });
    assert.equal(staleHome.kind, "NO_ROUTE");
    const offlineHero = resolveHeroModel({ home: staleHome, hydrating: false, trackingStatus: "OPEN", isOnline: false, prefetchStatus: "CACHED_OFFLINE" });
    assert.notEqual(offlineHero.kind === "ACTIVE" ? offlineHero.title : "", "Resume Active Route");
    const liveYesterday = resolveMrHomeState({
      isBenched: false,
      payload: payload([plan(dayStops, { plan_date: "2026-12-15", route_started_at: "2026-12-15T04:00:00.000Z" })], { ist_date: "2026-12-15" }),
      todayIst: "2026-12-15",
    });
    assert.equal(liveYesterday.kind, "ROUTE");
    const hero = resolveHeroModel({ home: liveYesterday, hydrating: false, trackingStatus: "OPEN", todayIst: "2026-12-16" });
    assert.equal(hero.kind === "ACTIVE" && hero.title, "View Today's Summary");
  });

  it("never opens the map from a snapshot that is not a published TRACKING session", () => {
    const planId = "00000000-0000-4000-8000-0000000000aa";
    assert.equal(publishedTrackingSession({ hydrated: false, state: { status: "TRACKING", routePlanId: planId } }, planId), false);
    assert.equal(publishedTrackingSession({ hydrated: true, state: null }, planId), false);
    assert.equal(publishedTrackingSession({ hydrated: true, state: { status: "ENDED", routePlanId: planId } }, planId), false);
    assert.equal(publishedTrackingSession({ hydrated: true, state: { status: "TRACKING", routePlanId: planId } }, planId), true);
  });

  it("a published empty snapshot wins over a stale SQLite read", () => {
    const stale = { status: "TRACKING" as const };
    const shown = selectDisplayedTracker({ hydrated: true, state: null, config: "live" }, { state: stale, config: "old" });
    assert.equal(shown.state, null);
    assert.equal(shown.hydrated, true);
    const cold = selectDisplayedTracker({ hydrated: false, state: null, config: "live" }, { state: stale, config: "old" });
    assert.equal(cold.state, stale);
    assert.equal(cold.hydrated, true);
  });
});

describe("Sign Out → re-login → prefetch", () => {
  async function bundle(h: Awaited<ReturnType<typeof createRuntimeHarness>>, routePlan: ReturnType<typeof plan>) {
    const istDate = getCurrentIstDateString(new Date(h.clock.wallMs));
    await saveMorningPrefetch(h.db, USER_ID, payload([{ ...routePlan, plan_date: istDate }], { ist_date: istDate }), new Date(h.clock.wallMs));
  }

  it("an already-ACTIVE route resumes after the wipe, survives the 23:30 IST cutoff, accepts Add Stop, and End Route leaves the session", async () => {
    const h = await createRuntimeHarness();
    const cutoff = routeCutoffMs(h.clock.wallMs);
    h.clock.advance((cutoff - h.clock.wallMs) / 1000 + 120);
    const routePlan = plan([stop(1, [doctorAt(BASE)])], { route_started_at: new Date(T0).toISOString() });
    await bundle(h, routePlan);
    assert.equal(await loadTrackerState(h.db, USER_ID), null, "Sign Out deleted the local session");

    const started = await h.runtime.startRoute(routePlan);
    assert.deepEqual(started, { ok: true, resumed: false });
    assert.equal(publishedTrackingSession(h.runtime.getSnapshot(), routePlan.id), true);

    await h.runtime.handleLocationPing(h.clock.fix(north(10)));
    assert.equal(h.runtime.getSnapshot().state?.status, "TRACKING", "a GPS fix must not delete a route the bundle still calls active");
    const added = await h.runtime.addAdHocStop({ entity: adHocSubject(north(900)), areaIds: [AREA_ID] });
    assert.equal(typeof added.stopId, "string");

    const ended = await h.runtime.endRoute(DAY_NOTE);
    assert.deepEqual(ended, { outcome: "ENDED" });
    assert.equal(h.runtime.getSnapshot().state?.status, "ENDED");
    assert.equal(h.location.continuous, null);
    const again = await h.runtime.endRoute("no");
    assert.deepEqual(again, { outcome: "ALREADY_ENDED" });
    assert.equal((await h.runtime.readTracking()).state?.status, "ENDED");
    assert.equal(countOf(await outboxTypes(h.db), "ROUTE_ENDED"), 1);
  });

  it("keeps a morning session past 23:30 IST when today's bundle still has the route active", async () => {
    const h = await createRuntimeHarness();
    const routePlan = plan([stop(1, [doctorAt(BASE)])], { route_started_at: new Date(h.clock.wallMs).toISOString() });
    await bundle(h, routePlan);
    assert.deepEqual(await h.runtime.startRoute(routePlan), { ok: true, resumed: false });
    const cutoff = routeCutoffMs(h.clock.wallMs);
    h.clock.advance((cutoff - h.clock.wallMs) / 1000 + 30);
    await h.runtime.handleLocationPing(h.clock.fix(north(20)));
    assert.equal((await h.runtime.readTracking()).state?.status, "TRACKING");
    assert.equal(h.runtime.getSnapshot().state?.status, "TRACKING");
  });

  it("an already-ENDED route cannot be started, and a leftover local session is closed instead of tracked", async () => {
    const h = await createRuntimeHarness();
    const active = plan([stop(1, [doctorAt(BASE)])], { route_started_at: new Date(h.clock.wallMs).toISOString() });
    await bundle(h, active);
    await h.runtime.startRoute(active);
    assert.equal(h.runtime.getSnapshot().state?.status, "TRACKING");

    const ended = { ...active, route_ended_at: new Date(h.clock.wallMs + 60_000).toISOString() };
    await bundle(h, ended);
    await h.runtime.handleLocationPing(h.clock.fix(north(10)));
    assert.equal(h.runtime.getSnapshot().state?.status, "ENDED");
    assert.equal(h.location.continuous, null, "tracking hardware is stopped");
    assert.equal(countOf(await outboxTypes(h.db), "ROUTE_ENDED"), 0, "the server already ended it");

    const refused = await h.runtime.startRoute(ended);
    assert.deepEqual(refused, { ok: false, code: "ROUTE_ALREADY_ENDED", message: ROUTE_ALREADY_ENDED_MESSAGE });
    assert.equal(publishedTrackingSession(h.runtime.getSnapshot(), ended.id), false);

    await clearTrackerState(h.db, USER_ID);
    const afterWipe = await h.runtime.startRoute(ended);
    assert.deepEqual(afterWipe, { ok: false, code: "ROUTE_ALREADY_ENDED", message: ROUTE_ALREADY_ENDED_MESSAGE });
    assert.notEqual(h.runtime.getSnapshot().state?.status, "TRACKING");
  });

  it("an active 2026-12-15 session opened on 2026-12-16 while offline is ended: no resume and no map tracking", async () => {
    const startedAt = Date.parse("2026-12-15T18:01:00.000Z");
    const h = await createRuntimeHarness({ clock: createFakeClock({ wallMs: startedAt, monotonicMs: 1_000 }) });
    const routePlan = plan([stop(1, [doctorAt(BASE)])], {
      plan_date: "2026-12-15",
      route_started_at: new Date(startedAt).toISOString(),
    });
    await bundle(h, routePlan);
    assert.deepEqual(await h.runtime.startRoute(routePlan), { ok: true, resumed: false });
    assert.equal(h.runtime.getSnapshot().state?.status, "TRACKING");

    const nextMorning = Date.parse("2026-12-16T04:00:00.000Z");
    h.clock.advance((nextMorning - h.clock.wallMs) / 1000);
    const after = await createRuntimeHarness({ db: h.db, clock: h.clock });
    assert.deepEqual(await after.runtime.restoreActiveRouteIfNeeded(), { status: "NO_ROUTE" });
    assert.equal(await loadTrackerState(h.db, USER_ID), null);
    assert.equal(after.location.continuous, null);
    assert.deepEqual(after.location.armHistory, []);

    const refused = await after.runtime.startRoute(routePlan);
    assert.deepEqual(refused, { ok: false, code: "ROUTE_ALREADY_ENDED", message: ROUTE_ALREADY_ENDED_MESSAGE });
    assert.notEqual(after.runtime.getSnapshot().state?.status, "TRACKING");
    assert.equal(after.location.continuous, null);
  });

  it("End Route on a session SQLite no longer has publishes the clear and does not leave a tracking snapshot behind", async () => {
    const h = await createRuntimeHarness();
    const routePlan = plan([stop(1, [doctorAt(BASE)])]);
    await h.runtime.startRoute(routePlan);
    const stale = h.runtime.getSnapshot().state;
    assert.equal(stale?.status, "TRACKING");
    await clearTrackerState(h.db, USER_ID);

    const result = await h.runtime.endRoute(DAY_NOTE);
    assert.deepEqual(result, { outcome: "ALREADY_ENDED" });
    assert.equal(h.runtime.getSnapshot().state, null);
    assert.equal(h.runtime.getSnapshot().hydrated, true);
    const shown = selectDisplayedTracker(h.runtime.getSnapshot(), { state: stale, config: h.runtime.getSnapshot().config });
    assert.equal(shown.state, null);
    assert.equal(countOf(await outboxTypes(h.db), "ROUTE_ENDED"), 0);
  });
});
