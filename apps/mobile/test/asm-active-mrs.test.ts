import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MyTerritoriesResponse } from "../src/api/read-models";
import {
  buildActiveMrsGroups,
  formatCheckedInAgo,
  formatLastActiveAgo,
  hasMrEndedRouteToday,
  isMrOnRouteNow,
  mrAreasMap,
  withRouteTimes,
  type ActiveMrSourceRow,
} from "../src/features/asm/asm-active-mrs";
import { asmSource, uuid } from "./support/home-fixtures";

const NOW_MS = Date.parse("2026-12-07T05:00:00.000Z");
const ago = (ms: number) => new Date(NOW_MS - ms).toISOString();
const MIN = 60_000;
const HR = 60 * MIN;
const DAY = 24 * HR;

const row = (overrides: Partial<ActiveMrSourceRow> & { full_name: string }): ActiveMrSourceRow => ({
  mr_id: uuid(),
  employee_code: null,
  assigned_area_count: 1,
  planned: 0,
  completed: 0,
  did_not_meet: 0,
  mr_diverted: 0,
  route_started_at: null,
  route_ended_at: null,
  ...overrides,
});

type AsmTerritory = Extract<MyTerritoriesResponse, { role: "ASM" }>;
const territoryFor = (assignments: { mrId: string; name: string; areas: string[] }[]): AsmTerritory => ({
  role: "ASM",
  zones: [
    {
      id: uuid(),
      name: "Zone 1",
      region: { id: uuid(), code: "BLR", name: "Bengaluru" },
      areas: assignments.flatMap(({ mrId, name, areas }) =>
        areas.map((area) => ({ id: uuid(), code: area.toUpperCase(), name: area, micro_areas: [], mr: { id: mrId, full_name: name, employee_code: null }, needs_mr: false })),
      ),
    },
  ],
});

describe("isMrOnRouteNow / hasMrEndedRouteToday", () => {
  it("only a started, not-ended route is on route now", () => {
    assert.equal(isMrOnRouteNow({ route_started_at: ago(HR), route_ended_at: null }), true);
    assert.equal(isMrOnRouteNow({ route_started_at: ago(HR), route_ended_at: ago(MIN) }), false);
    assert.equal(isMrOnRouteNow({ route_started_at: null, route_ended_at: null }), false);
    assert.equal(isMrOnRouteNow({}), false);
  });

  it("ended means started and ended", () => {
    assert.equal(hasMrEndedRouteToday({ route_started_at: ago(HR), route_ended_at: ago(MIN) }), true);
    assert.equal(hasMrEndedRouteToday({ route_started_at: ago(HR), route_ended_at: null }), false);
    assert.equal(hasMrEndedRouteToday({ route_started_at: null, route_ended_at: null }), false);
  });
});

describe("formatCheckedInAgo", () => {
  it("counts minutes, then hours", () => {
    assert.equal(formatCheckedInAgo(ago(30_000), NOW_MS), "Checked in just now");
    assert.equal(formatCheckedInAgo(ago(MIN), NOW_MS), "Checked in 1 min ago");
    assert.equal(formatCheckedInAgo(ago(12 * MIN + 30_000), NOW_MS), "Checked in 12 mins ago");
    assert.equal(formatCheckedInAgo(ago(HR + 20 * MIN), NOW_MS), "Checked in 1 hr ago");
    assert.equal(formatCheckedInAgo(ago(3 * HR), NOW_MS), "Checked in 3 hrs ago");
  });

  it("a device clock behind the server never reads negative", () => {
    assert.equal(formatCheckedInAgo(ago(-5 * MIN), NOW_MS), "Checked in just now");
  });

  it("falls back to On route without a usable timestamp", () => {
    assert.equal(formatCheckedInAgo(null, NOW_MS), "On route");
    assert.equal(formatCheckedInAgo(undefined, NOW_MS), "On route");
    assert.equal(formatCheckedInAgo("garbage", NOW_MS), "On route");
  });
});

describe("formatLastActiveAgo", () => {
  it("a brand-new MR reads No activity yet, never NaN or 1970", () => {
    assert.equal(formatLastActiveAgo(null, NOW_MS), "No activity yet");
    assert.equal(formatLastActiveAgo(undefined, NOW_MS), "No activity yet");
    assert.equal(formatLastActiveAgo("not a date", NOW_MS), "No activity yet");
  });

  it("counts minutes, hours, then days", () => {
    assert.equal(formatLastActiveAgo(ago(20_000), NOW_MS), "Active just now");
    assert.equal(formatLastActiveAgo(ago(MIN), NOW_MS), "Active 1 min ago");
    assert.equal(formatLastActiveAgo(ago(15 * MIN), NOW_MS), "Active 15 mins ago");
    assert.equal(formatLastActiveAgo(ago(HR), NOW_MS), "Active 1 hr ago");
    assert.equal(formatLastActiveAgo(ago(2 * HR + 59 * MIN), NOW_MS), "Active 2 hrs ago");
    assert.equal(formatLastActiveAgo(ago(DAY + 3 * HR), NOW_MS), "Active 1 day ago");
    assert.equal(formatLastActiveAgo(ago(4 * DAY), NOW_MS), "Active 4 days ago");
  });

  it("a device clock behind the server never reads negative", () => {
    assert.equal(formatLastActiveAgo(ago(-10 * MIN), NOW_MS), "Active just now");
  });
});

describe("buildActiveMrsGroups", () => {
  const onRouteEarly = row({ full_name: "Bharat Shah", route_started_at: ago(3 * HR), planned: 20, completed: 2 });
  const onRouteLate = row({ full_name: "Arjun Das", route_started_at: ago(12 * MIN), planned: 8, completed: 1, assigned_area_count: 3 });
  const ended = row({ full_name: "Asha Rao", route_started_at: ago(5 * HR), route_ended_at: ago(2 * HR), last_active_at: ago(2 * HR), planned: 10, completed: 10 });
  const notStarted = row({ full_name: "Chitra Nair", last_active_at: ago(2 * DAY), assigned_area_count: 0 });
  const brandNew = row({ full_name: "Dev Kumar", last_active_at: null });
  const brandNewToo = row({ full_name: "Deepa Iyer" });
  const mrs = [notStarted, brandNew, ended, onRouteEarly, brandNewToo, onRouteLate];
  const territory = territoryFor([
    { mrId: onRouteLate.mr_id, name: "Arjun Das", areas: ["Jayanagar", "BTM", "JP Nagar"] },
    { mrId: onRouteEarly.mr_id, name: "Bharat Shah", areas: ["Powai"] },
  ]);

  it("splits on-route from ended, not-started and brand-new MRs, with honest sorting and labels", () => {
    const groups = buildActiveMrsGroups(mrs, territory, { isStaleDay: false, nowMs: NOW_MS });
    assert.deepEqual(
      groups.active.map((card) => [card.fullName, card.areaLabel, card.checkedInLabel, card.met, card.planned]),
      [
        ["Arjun Das", "Jayanagar +2", "Checked in 12 mins ago", 1, 8],
        ["Bharat Shah", "Powai", "Checked in 3 hrs ago", 2, 20],
      ],
    );
    assert.deepEqual(
      groups.inactive.map((card) => [card.fullName, card.status, card.statusLabel, card.lastActiveLabel, card.areaLabel]),
      [
        ["Asha Rao", "ENDED", "Route ended", "Active 2 hrs ago", "1 area"],
        ["Chitra Nair", "NOT_STARTED", "Not started", "Active 2 days ago", "No area assigned"],
        ["Deepa Iyer", "NOT_STARTED", "Not started", "No activity yet", "1 area"],
        ["Dev Kumar", "NOT_STARTED", "Not started", "No activity yet", "1 area"],
      ],
    );
  });

  it("falls back to route_ended_at when an older cache has no last_active_at", () => {
    const legacy = row({ full_name: "Asha Rao", route_started_at: ago(6 * HR), route_ended_at: ago(45 * MIN) });
    const [card] = buildActiveMrsGroups([legacy], null, { isStaleDay: false, nowMs: NOW_MS }).inactive;
    assert.equal(card?.effectiveLastActiveAt, legacy.route_ended_at);
    assert.equal(card?.lastActiveLabel, "Active 45 mins ago");
    assert.equal(card?.status, "ENDED");
  });

  it("a snapshot from an earlier day never shows yesterday's open route as live", () => {
    const groups = buildActiveMrsGroups(mrs, territory, { isStaleDay: true, nowMs: NOW_MS });
    assert.deepEqual(groups.active, []);
    assert.equal(groups.inactive.length, mrs.length);
    assert.ok(groups.inactive.every((card) => card.status === "UNKNOWN" && card.met === 0 && card.planned === 0));
    assert.equal(groups.inactive.find((card) => card.fullName === "Arjun Das")?.lastActiveLabel, "Active 12 mins ago");
    assert.equal(groups.inactive.find((card) => card.fullName === "Dev Kumar")?.lastActiveLabel, "No activity yet");
  });

  it("maps area names per MR from the cached territory", () => {
    assert.deepEqual(mrAreasMap(territory).get(onRouteLate.mr_id), ["Jayanagar", "BTM", "JP Nagar"]);
    assert.equal(mrAreasMap(null).size, 0);
  });

  it("joins the roster with each MR's first published route", () => {
    const source = asmSource();
    const joined = withRouteTimes(source);
    assert.deepEqual(
      joined.map((mr) => [mr.full_name, mr.route_started_at, mr.route_ended_at]),
      [
        ["Asha Rao", "2026-12-07T03:00:00.000Z", "2026-12-07T10:00:00.000Z"],
        ["Bharat Shah", "2026-12-07T03:30:00.000Z", null],
        ["Chitra Nair", null, null],
      ],
    );
  });
});
