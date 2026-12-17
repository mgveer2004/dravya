import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveAreaPills } from "../src/features/home/area-pills";
import { resolveGpsStatus } from "../src/features/home/gps-status";
import { resolveHeaderSync } from "../src/features/home/header-sync";
import { HERO_MESSAGES, resolveHeroModel } from "../src/features/home/hero-model";
import { isJointVisitDay, jointVisitBannerText } from "../src/features/home/joint-visit";
import { resolvePlannerSubtitle } from "../src/features/home/planner-subtitle";
import { EMPTY_TODAY_METRICS, resolveTodayMetrics } from "../src/features/home/today-metrics";
import { buildUpcomingSchedule, getUpcomingRange } from "../src/features/home/upcoming-schedule";
import { getMrTabBarMetrics } from "../src/components/tab-bar-metrics";
import { resolveMrHomeState } from "../src/home/mr-home-state";
import { addIstDays } from "../src/utils/ist-date";
import { payload, plan, stop, target, TODAY } from "./support/home-fixtures";

const home = (p: ReturnType<typeof payload> | null, isBenched = false) => resolveMrHomeState({ isBenched, payload: p, todayIst: TODAY });

describe("resolveHeroModel", () => {
  it("shows the skeleton while hydrating, never a not-downloaded message", () => {
    assert.deepEqual(resolveHeroModel({ home: home(null), hydrating: true }), { kind: "LOADING" });
  });

  it("benched is shown immediately with the exact copy", () => {
    assert.deepEqual(resolveHeroModel({ home: home(null, true), hydrating: true }), { kind: "DISABLED", message: HERO_MESSAGES.benched, canDownload: false });
    assert.equal(HERO_MESSAGES.benched, "You have no territory assigned yet. Your ASM will assign one.");
  });

  it("disabled copy for no visits and off-duty days", () => {
    const none = resolveHeroModel({ home: home(payload([])), hydrating: false });
    assert.deepEqual(none, { kind: "DISABLED", message: "No visits planned today. Please contact your ASM.", canDownload: false });
    const off = resolveHeroModel({ home: home(payload([plan([], { day_type: "LEAVE" })])), hydrating: false });
    assert.deepEqual(off, { kind: "DISABLED", message: "You are marked off-duty today.", canDownload: false });
  });

  it("offers a download only once hydration finished and nothing is cached", () => {
    const model = resolveHeroModel({ home: home(null), hydrating: false, isOnline: false });
    assert.equal(model.kind, "DISABLED");
    if (model.kind === "DISABLED") assert.equal(model.canDownload, true);
  });

  it("uses the 'connect to the internet' copy only for a genuine offline / unreachable state", () => {
    const offline = resolveHeroModel({ home: home(null), hydrating: false, isOnline: false });
    assert.equal(offline.kind === "DISABLED" && offline.message, HERO_MESSAGES.notDownloaded);
    const unreachable = resolveHeroModel({ home: home(null), hydrating: false, isOnline: true, prefetchStatus: "NOT_DOWNLOADED" });
    assert.equal(unreachable.kind === "DISABLED" && unreachable.message, HERO_MESSAGES.notDownloaded);
  });

  it("never tells an online user to connect to the internet", () => {
    const failed = resolveHeroModel({ home: home(null), hydrating: false, isOnline: true, prefetchStatus: null });
    assert.deepEqual(failed, { kind: "DISABLED", message: HERO_MESSAGES.loadFailed, canDownload: true });
    assert.notEqual(failed.kind === "DISABLED" && failed.message, HERO_MESSAGES.notDownloaded);
  });

  it("online with a successful, empty route shows the calm 'no visits' state", () => {
    const model = resolveHeroModel({ home: home(payload([])), hydrating: false, isOnline: true, prefetchStatus: "SYNCED_TODAY" });
    assert.deepEqual(model, { kind: "DISABLED", message: "No visits planned today. Please contact your ASM.", canDownload: false });
  });

  it("start / resume titles with real stop and target counts", () => {
    const stops = [stop(1, [target(), target({ kind: "CHEMIST", is_linked_chemist: true })]), stop(2, [target({ kind: "CHEMIST" })]), stop(3, [target()])];
    const planned = resolveHeroModel({ home: home(payload([plan(stops)])), hydrating: false });
    assert.deepEqual(planned, { kind: "ACTIVE", status: "PLANNED", title: "Start Today's Route", subtitle: "4 stops planned • 4 targets", live: false });
    const live = resolveHeroModel({ home: home(payload([plan(stops, { route_started_at: "2026-12-07T03:00:00.000Z" })])), hydrating: false });
    assert.equal(live.kind === "ACTIVE" && live.title, "Resume Active Route");
    assert.equal(live.kind === "ACTIVE" && live.live, true);
  });

  it("singular wording for one stop / one target", () => {
    const model = resolveHeroModel({ home: home(payload([plan([stop(1, [target()])])])), hydrating: false });
    assert.equal(model.kind === "ACTIVE" && model.subtitle, "1 stop planned • 1 target");
  });
});

describe("resolveTodayMetrics", () => {
  it("counts met doctors against planned doctors and met chemists", () => {
    const stops = [
      stop(1, [target({ status: "ON_SITE" })]),
      stop(2, [target({ status: "SUBMITTED_VIA_WATERMARK" }), target({ kind: "CHEMIST", is_linked_chemist: true, status: "ON_SITE" })]),
      stop(3, [target({ status: "DID_NOT_MEET" })]),
      stop(4, [target({ kind: "CHEMIST", status: "ON_SITE" })]),
      stop(5, [target({ kind: "CHEMIST", status: "PLANNED" })]),
    ];
    assert.deepEqual(resolveTodayMetrics(payload([plan(stops)]), TODAY), { doctorsMet: 2, doctorsPlanned: 3, chemistsMet: 2 });
  });

  it("ignores unapproved ad-hoc stops", () => {
    const stops = [stop(1, [target({ status: "ON_SITE" })]), stop(2, [target({ status: "ON_SITE" })], { origin: "MR_AD_HOC" })];
    assert.deepEqual(resolveTodayMetrics(payload([plan(stops)]), TODAY), { doctorsMet: 1, doctorsPlanned: 1, chemistsMet: 0 });
  });

  it("is all zeros with no bundle, a stale bundle or an off-duty plan", () => {
    assert.deepEqual(resolveTodayMetrics(null, TODAY), EMPTY_TODAY_METRICS);
    assert.deepEqual(resolveTodayMetrics(payload([plan([stop(1, [target()])])], { ist_date: "2026-12-06" }), TODAY), EMPTY_TODAY_METRICS);
    assert.deepEqual(resolveTodayMetrics(payload([plan([stop(1, [target()])], { day_type: "LEAVE" })]), TODAY), EMPTY_TODAY_METRICS);
  });
});

describe("joint visit banner", () => {
  it("only on a published joint-visit day for today", () => {
    assert.equal(isJointVisitDay(payload([plan([], { is_joint_visit_day: true })]), TODAY), true);
    assert.equal(isJointVisitDay(payload([plan([], { is_joint_visit_day: false })]), TODAY), false);
    assert.equal(isJointVisitDay(payload([plan([])]), TODAY), false);
    assert.equal(isJointVisitDay(payload([plan([], { is_joint_visit_day: true, status: "DRAFT" })]), TODAY), false);
    assert.equal(isJointVisitDay(null, TODAY), false);
  });

  it("uses the ASM name when known and a safe fallback otherwise", () => {
    assert.equal(jointVisitBannerText("Rohan Mehta"), "Joint Visit Day — ASM Rohan Mehta is scheduled with you today.");
    assert.equal(jointVisitBannerText(null), "Joint Visit Day — your ASM is scheduled with you today.");
  });
});

describe("area pills", () => {
  it("primary code plus +N for the rest", () => {
    const areas = [{ code: "DEV-TST-01", name: "A" }, { code: "DEV-TST-02", name: "B" }, { code: "DEV-TST-03", name: "C" }];
    const pills = resolveAreaPills(areas);
    assert.equal(pills.primary, "DEV-TST-01");
    assert.equal(pills.extra, 2);
    assert.equal(resolveAreaPills([areas[0]!]).extra, 0);
    assert.deepEqual(resolveAreaPills([]), { primary: null, extra: 0, all: [] });
  });
});

describe("header sync pill", () => {
  const sync = (pending: number, isOnline: boolean | null, extra: Partial<Parameters<typeof resolveHeaderSync>[0]> = {}) =>
    resolveHeaderSync({ pending, pendingGps: 0, isOnline, ...extra });

  it("Synced, Offline and Offline · N pending", () => {
    assert.deepEqual([sync(0, true).label, sync(0, true).tone], ["Synced", "success"]);
    assert.equal(sync(0, null).label, "Synced", "unknown connectivity never flashes Offline");
    assert.deepEqual([sync(3, false).label, sync(3, false).tone], ["Offline · 3 pending", "warning"]);
    assert.equal(sync(0, false).label, "Offline");
  });

  it("says Syncing… only while a request is actually running", () => {
    assert.equal(sync(2, true).label, "Pending · 2", "idle with records waiting is Pending, not Syncing");
    assert.equal(sync(2, true, { syncing: true }).label, "Syncing…");
    assert.equal(sync(2, false, { syncing: true }).label, "Offline · 2 pending", "offline wins over a stale running flag");
    const failedAttempt = sync(2, true, { lastSyncStop: "NETWORK" });
    assert.equal(failedAttempt.label, "Pending · 2");
    assert.match(failedAttempt.detail, /Couldn't reach the Dravya server/);
  });

  it("device repro: 1,418 rows offline, mostly GPS, never shows Syncing · 1418", () => {
    const offline = resolveHeaderSync({ pending: 1418, pendingGps: 1406, isOnline: false, lastSyncStop: "NETWORK" });
    assert.equal(offline.label, "Offline · 12 pending");
    assert.equal(offline.workPending, 12);
    assert.equal(offline.gpsPending, 1406);
    assert.match(offline.detail, /12 work records and 1406 GPS points/);
    const serverDown = resolveHeaderSync({ pending: 1418, pendingGps: 1406, isOnline: true, lastSyncStop: "SERVER" });
    assert.equal(serverDown.label, "Pending · 12");
    assert.doesNotMatch(serverDown.label, /Syncing/);
  });

  it("GPS points alone read as Pending without a count", () => {
    const gpsOnly = resolveHeaderSync({ pending: 40, pendingGps: 40, isOnline: true });
    assert.equal(gpsOnly.label, "Pending");
    assert.equal(gpsOnly.workPending, 0);
    assert.equal(resolveHeaderSync({ pending: 40, pendingGps: 40, isOnline: false }).label, "Offline");
  });

  it("a rejected record never reads as Synced", () => {
    const failed = sync(0, true, { failed: 1, failedCode: "VALIDATION_FAILED" });
    assert.equal(failed.label, "Sync failed");
    assert.equal(failed.tone, "warning");
    assert.match(failed.detail, /VALIDATION_FAILED/);
  });
});

describe("planner subtitle and GPS status", () => {
  it("planner caption", () => {
    assert.deepEqual(resolvePlannerSubtitle(null), { text: "Nothing scheduled today", hasEvent: false });
    assert.deepEqual(resolvePlannerSubtitle("  Team meeting "), { text: "Team meeting", hasEvent: true });
  });

  it("GPS pill needs foreground and background", () => {
    assert.equal(resolveGpsStatus({ foreground: true, background: true }).tone, "success");
    assert.equal(resolveGpsStatus({ foreground: true, background: false }).tone, "warning");
    assert.equal(resolveGpsStatus({ foreground: false, background: false }).tone, "error");
    assert.equal(resolveGpsStatus(null).tone, "warning");
  });
});

describe("upcoming schedule", () => {
  it("addIstDays crosses month and year boundaries", () => {
    assert.equal(addIstDays("2026-12-31", 1), "2027-01-01");
    assert.equal(addIstDays("2026-03-01", -1), "2026-02-28");
    assert.equal(addIstDays("garbage", 3), "garbage");
  });

  it("looks 7 days ahead, excluding today", () => {
    assert.deepEqual(getUpcomingRange(TODAY), { from: "2026-12-08", to: "2026-12-14" });
  });

  it("lists published future plans in date order with doctors and a chemist count", () => {
    const d1 = stop(1, [target({ name: "Dr. A", clinic_name: "Clinic A" })]);
    const d2 = stop(2, [target({ name: "Dr. B" }), target({ kind: "CHEMIST" })]);
    const adHoc = stop(3, [target({ name: "Dr. Z" })], { origin: "MR_AD_HOC" });
    const days = buildUpcomingSchedule(
      [
        plan([d1], { plan_date: "2026-12-10" }),
        plan([d1, d2, adHoc], { plan_date: "2026-12-09" }),
        plan([], { plan_date: "2026-12-11", day_type: "LEAVE" }),
        plan([d1], { plan_date: "2026-12-12", status: "DRAFT" }),
        plan([d1], { plan_date: TODAY }),
        plan([d1], { plan_date: "2026-12-20" }),
      ],
      TODAY,
    );
    assert.deepEqual(days.map((d) => [d.istDate, d.kind]), [["2026-12-09", "WORKDAY"], ["2026-12-10", "WORKDAY"], ["2026-12-11", "OFF_DUTY"]]);
    assert.deepEqual(days[0]!.doctors.map((d) => d.name), ["Dr. A", "Dr. B"]);
    assert.equal(days[0]!.chemistCount, 1);
    assert.equal(days[0]!.doctors[0]!.subtitle, "Clinic A");
  });
});

describe("MR tab bar metrics", () => {
  it("is 62 + inset tall with at least 10dp bottom padding", () => {
    assert.deepEqual(getMrTabBarMetrics(0), { height: 62, paddingBottom: 10 });
    assert.deepEqual(getMrTabBarMetrics(34), { height: 96, paddingBottom: 34 });
  });
});
