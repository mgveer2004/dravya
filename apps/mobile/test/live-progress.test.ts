import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NEXT_STEP_OPTIONS } from "../src/features/visits/components/visit-form-options";
import { applyTrackerResolutions, countLocalMetVisits, mergeMonthVisits, type TrackerResolutionSource } from "../src/home/live-progress";
import { resolveHeroModel } from "../src/features/home/hero-model";
import { resolveMrHomeState, routeStatusLabel } from "../src/home/mr-home-state";
import { resolveTodayMetrics } from "../src/features/home/today-metrics";
import { payload, plan, stop, target, TODAY } from "./support/home-fixtures";

const resolve = (p: ReturnType<typeof payload>) => resolveMrHomeState({ isBenched: false, payload: p, todayIst: TODAY });

describe("route census", () => {
  it("lists every doctor on a shared gate, so stops, Doctors (N) and Doctor Visits agree", () => {
    const linked = target({ kind: "CHEMIST", name: "Lakshmi Medicals", is_linked_chemist: true });
    const vikram = target({ name: "Dr. Vikram Rao" });
    const stops = [
      stop(1, [target({ name: "Dr. Ananya" })]),
      stop(2, [vikram, linked]),
      stop(3, [target({ name: "Dr. Meera Nair" })]),
      stop(4, [target({ name: "Dr. Meera Iyer" }), target({ name: "Dr. Arjun Menon" })]),
      stop(5, [target({ name: "Dr. Karthik" })]),
    ];
    const bundle = payload([plan(stops)]);
    const state = resolve(bundle);
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;

    assert.equal(state.totalStops, 7);
    assert.equal(state.doctorCount, 6);
    assert.equal(state.chemistCount, 0);
    assert.equal(state.linkedChemistCount, 1);
    assert.equal(resolveTodayMetrics(bundle, TODAY).doctorsPlanned, 6);
    assert.equal(state.stops.filter((row) => row.entityType === "DOCTOR").length, 6);
    assert.deepEqual(
      state.stops.map((row) => row.entityName),
      ["Dr. Ananya", "Dr. Vikram Rao", "Dr. Meera Nair", "Dr. Meera Iyer", "Dr. Arjun Menon", "Dr. Karthik"],
    );
    const vikramRow = state.stops.find((row) => row.entityName === "Dr. Vikram Rao");
    assert.equal(vikramRow?.linkedChemists.length, 1);
    assert.equal(vikramRow?.linkedChemists[0]?.name, "Lakshmi Medicals");
    assert.equal(vikramRow?.linkedChemists[0]?.status, "PLANNED");
    assert.equal(state.stops.some((row) => row.entityName === "Lakshmi Medicals"), false);
  });

  it("counts a linked chemist in the stop total, so 1 doctor + 1 linked chemist is 2 of 7", () => {
    const linked = target({ kind: "CHEMIST", name: "Lakshmi Medicals", is_linked_chemist: true, status: "ON_SITE" });
    const vikram = target({ name: "Dr. Vikram Rao", status: "ON_SITE" });
    const stops = [
      stop(1, [target({ name: "Dr. Ananya" })]),
      stop(2, [vikram, linked]),
      stop(3, [target({ name: "Dr. Meera Nair" })]),
      stop(4, [target({ name: "Dr. Meera Iyer" }), target({ name: "Dr. Arjun Menon" })]),
      stop(5, [target({ name: "Dr. Karthik" })]),
    ];
    const ended = payload([
      plan(stops, { route_started_at: "2026-12-07T03:00:00.000Z", route_ended_at: "2026-12-07T10:00:00.000Z" }),
    ]);
    const state = resolve(ended);
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;
    assert.equal(state.totalStops, 7);
    assert.equal(state.completedStops, 2);
    assert.equal(state.doctorCount, 6);
    assert.equal(state.linkedChemistCount, 1);
    assert.equal(state.stops.some((row) => row.entityName === "Lakshmi Medicals"), false);
    assert.equal(state.stops.find((row) => row.entityName === "Dr. Vikram Rao")?.linkedChemists[0]?.status, "VISITED");

    const summary = resolveHeroModel({ home: state, hydrating: false });
    assert.equal(summary.kind === "ACTIVE" && summary.title, "View Today's Summary");
    assert.equal(summary.kind === "ACTIVE" && summary.subtitle, "2 of 7 stops completed");

    const plannedStops = stops.map((row) => ({
      ...row,
      targets: row.targets.map((item) => ({ ...item, status: "PLANNED" })),
    }));
    const planned = resolve(payload([plan(plannedStops)]));
    const hero = resolveHeroModel({ home: planned, hydrating: false });
    assert.equal(hero.kind === "ACTIVE" && hero.subtitle, "7 stops planned • 7 targets");
  });
});

describe("tracker overlay", () => {
  const doctor = target({ name: "Dr. Vikram Rao" });
  const linked = target({ kind: "CHEMIST", name: "Lakshmi Medicals", is_linked_chemist: true, status: "PLANNED" });
  const other = target({ name: "Dr. Arjun Menon" });
  const waiting = target({ name: "Dr. Waiting" });
  const route = plan([stop(1, [doctor, linked]), stop(2, [other]), stop(3, [waiting])]);
  const bundle = payload([route]);

  const tracker = (outcomes: { entityId: string; outcome: string | null }[], status: "TRACKING" | "ENDED" = "TRACKING"): TrackerResolutionSource => ({
    routePlanId: route.id,
    status,
    startedAtMs: Date.parse("2026-12-07T03:00:00.000Z"),
    endedAtMs: status === "ENDED" ? Date.parse("2026-12-07T10:00:00.000Z") : null,
    stops: [{ isAdHoc: false, entities: outcomes }],
  });

  it("paints local outcomes onto a still-planned bundle and does not count them twice after refresh", () => {
    const live = tracker([
      { entityId: doctor.id, outcome: "ON_SITE" },
      { entityId: linked.id, outcome: null },
      { entityId: other.id, outcome: "DID_NOT_MEET" },
    ]);
    const overlaid = applyTrackerResolutions(bundle, live);
    assert.notEqual(overlaid, bundle);
    const state = resolve(overlaid!);
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;

    assert.equal(state.status, "IN_PROGRESS");
    assert.equal(routeStatusLabel(state.status), "ACTIVE");
    assert.equal(state.completedStops, 2);
    assert.equal(state.totalStops, 4);
    assert.equal(state.stops.find((row) => row.entityName === "Dr. Vikram Rao")?.status, "VISITED");
    assert.equal(state.stops.find((row) => row.entityName === "Dr. Vikram Rao")?.linkedChemists[0]?.status, "PLANNED");
    assert.equal(state.stops.find((row) => row.entityName === "Dr. Arjun Menon")?.status, "DID_NOT_MEET");
    assert.deepEqual(resolveTodayMetrics(overlaid, TODAY), { doctorsMet: 1, doctorsPlanned: 3, chemistsMet: 0 });
    assert.equal(countLocalMetVisits(live, route.id), 1);

    const refreshed = payload([
      plan(
        [
          stop(1, [target({ ...doctor, status: "ON_SITE" }), linked]),
          stop(2, [target({ ...other, status: "DID_NOT_MEET" })]),
          stop(3, [waiting]),
        ],
        { id: route.id, route_started_at: "2026-12-07T03:00:00.000Z" },
      ),
    ]);
    const again = applyTrackerResolutions(refreshed, live);
    assert.deepEqual(resolveTodayMetrics(again, TODAY), { doctorsMet: 1, doctorsPlanned: 3, chemistsMet: 0 });
    assert.equal(mergeMonthVisits(10, 1, countLocalMetVisits(live, route.id)), 10);
  });

  it("a linked chemist keeps its own outcome, and ending the route completes the badge", () => {
    const live = tracker(
      [
        { entityId: doctor.id, outcome: "ON_SITE" },
        { entityId: linked.id, outcome: "ON_SITE" },
      ],
      "ENDED",
    );
    const overlaid = applyTrackerResolutions(bundle, live);
    const state = resolve(overlaid!);
    assert.equal(state.kind, "ROUTE");
    if (state.kind !== "ROUTE") return;
    assert.equal(state.status, "COMPLETED");
    assert.equal(routeStatusLabel(state.status), "COMPLETED");
    assert.equal(state.stops[0]?.linkedChemists[0]?.status, "VISITED");
    assert.equal(resolveTodayMetrics(overlaid, TODAY).chemistsMet, 1);
    assert.equal(countLocalMetVisits(live, route.id), 2);
    assert.equal(countLocalMetVisits(live, "00000000-0000-4000-8000-000000000099"), 0);
  });

  it("counts a met ad-hoc visit, because My Performance and the Home KPI both count every MET visit log", () => {
    const live = tracker([{ entityId: doctor.id, outcome: "ON_SITE" }]);
    const withAdHoc = { ...live, stops: [...live.stops, { isAdHoc: true, entities: [{ entityId: "ad-hoc-doctor", outcome: "SUBMITTED_VIA_WATERMARK" }] }] };
    assert.equal(countLocalMetVisits(withAdHoc, route.id), 2);
  });
});

describe("mergeMonthVisits", () => {
  it("adds only the met visits the server snapshot has not counted yet", () => {
    assert.equal(mergeMonthVisits(10, 2, 2), 10);
    assert.equal(mergeMonthVisits(10, 0, 2), 12);
    assert.equal(mergeMonthVisits(10, null, 2), 12);
    assert.equal(mergeMonthVisits(null, null, 0), null);
    assert.equal(mergeMonthVisits(null, null, 2), 2);
  });
});

describe("DoctorVisitForm next step", () => {
  it("labels TRIAL_CHECK as Trial check", () => {
    assert.equal(NEXT_STEP_OPTIONS.find((option) => option.value === "TRIAL_CHECK")?.label, "Trial check");
  });
});
