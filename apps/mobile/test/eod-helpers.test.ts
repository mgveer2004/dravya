import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatInr } from "../src/features/performance/format";
import {
  buildSixtyDayWindow,
  clampEodDate,
  EOD_WINDOW_DAYS,
  eodDayLabel,
  eodStepState,
  formatEodTime,
  formatUnits,
  getRouteStatusDisplay,
  groupEodDaysByMonth,
  shiftEodDate,
} from "../src/features/eod/eod-helpers";
import { getCurrentIstDateString } from "../src/utils/ist-date";

const TODAY = "2026-12-18";
const EARLIEST = "2026-10-20";

describe("EOD 60-day window", () => {
  it("covers today and the 59 IST days before it, newest first, with Today / Yesterday labels", () => {
    const window = buildSixtyDayWindow(TODAY);
    assert.equal(EOD_WINDOW_DAYS, 60);
    assert.equal(window.days.length, 60);
    assert.equal(window.latest, TODAY);
    assert.equal(window.earliest, EARLIEST);
    assert.deepEqual(window.days[0], { date: TODAY, label: "Today · Fri, 18 Dec" });
    assert.deepEqual(window.days[1], { date: "2026-12-17", label: "Yesterday · Thu, 17 Dec" });
    assert.deepEqual(window.days[2], { date: "2026-12-16", label: "Wed, 16 Dec" });
    assert.equal(window.days[59]?.date, EARLIEST);
    assert.equal(new Set(window.days.map((day) => day.date)).size, 60);
    for (let i = 1; i < window.days.length; i++) assert.ok((window.days[i]?.date ?? "") < (window.days[i - 1]?.date ?? ""));
  });

  it("groups the picker by month without reordering", () => {
    const groups = groupEodDaysByMonth(buildSixtyDayWindow(TODAY).days);
    assert.deepEqual(
      groups.map((group) => [group.title, group.days.length]),
      [
        ["December 2026", 18],
        ["November 2026", 30],
        ["October 2026", 12],
      ],
    );
    assert.equal(groups[0]?.days[0]?.date, TODAY);
    assert.equal(groups[2]?.days.at(-1)?.date, EARLIEST);
  });

  it("crosses year and leap-day boundaries", () => {
    const january = buildSixtyDayWindow("2027-01-05");
    assert.equal(january.earliest, "2026-11-07");
    assert.equal(january.days[5]?.date, "2026-12-31");
    assert.equal(groupEodDaysByMonth(january.days)[0]?.title, "January 2027");
    assert.equal(buildSixtyDayWindow("2028-03-01").days[1]?.date, "2028-02-29");
  });

  it("labels any date relative to today", () => {
    assert.equal(eodDayLabel(TODAY, TODAY), "Today · Fri, 18 Dec");
    assert.equal(eodDayLabel("2026-12-17", TODAY), "Yesterday · Thu, 17 Dec");
    assert.equal(eodDayLabel("2026-11-30", TODAY), "Mon, 30 Nov");
  });
});

describe("EOD date stepping", () => {
  it("steps one IST day at a time and never past today", () => {
    assert.equal(shiftEodDate(TODAY, -1, TODAY), "2026-12-17");
    assert.equal(shiftEodDate("2026-12-17", 1, TODAY), TODAY);
    assert.equal(shiftEodDate(TODAY, 1, TODAY), TODAY);
    assert.equal(shiftEodDate("2026-12-01", -1, TODAY), "2026-11-30");
  });

  it("never steps earlier than 59 days ago", () => {
    assert.equal(shiftEodDate(EARLIEST, -1, TODAY), EARLIEST);
    assert.equal(shiftEodDate("2026-10-21", -1, TODAY), EARLIEST);
    assert.equal(shiftEodDate(EARLIEST, 1, TODAY), "2026-10-21");
  });

  it("clamps out-of-window and malformed dates back into the window", () => {
    assert.equal(clampEodDate("2026-12-19", TODAY), TODAY);
    assert.equal(clampEodDate("2027-06-01", TODAY), TODAY);
    assert.equal(clampEodDate("2026-10-19", TODAY), EARLIEST);
    assert.equal(clampEodDate("2025-01-01", TODAY), EARLIEST);
    assert.equal(clampEodDate("not-a-date", TODAY), TODAY);
    assert.equal(shiftEodDate("2026-12-25", -1, TODAY), "2026-12-17");
  });

  it("disables the newer chevron on today and the older chevron on day -59", () => {
    assert.deepEqual(eodStepState(TODAY, TODAY), { canGoOlder: true, canGoNewer: false });
    assert.deepEqual(eodStepState(EARLIEST, TODAY), { canGoOlder: false, canGoNewer: true });
    assert.deepEqual(eodStepState("2026-11-15", TODAY), { canGoOlder: true, canGoNewer: true });
  });

  it("uses the IST calendar day for today, not UTC", () => {
    assert.equal(getCurrentIstDateString(new Date("2026-12-17T18:29:59.000Z")), "2026-12-17");
    assert.equal(getCurrentIstDateString(new Date("2026-12-17T18:30:00.000Z")), TODAY);
  });
});

describe("EOD formatting", () => {
  it("formats rupees in Indian grouping", () => {
    assert.match(formatInr(0), /^₹\s?0$/);
    assert.match(formatInr(1250), /^₹\s?1,250$/);
    assert.match(formatInr(125000), /^₹\s?1,25,000$/);
  });

  it("formats IST 12-hour times and an em dash when missing", () => {
    assert.equal(formatEodTime("2026-12-18T04:45:00.000Z"), "10:15 AM");
    assert.equal(formatEodTime("2026-12-18T13:15:00.000Z"), "6:45 PM");
    assert.equal(formatEodTime("2026-12-18T18:00:00.000Z"), "11:30 PM");
    assert.equal(formatEodTime(null), "—");
    assert.equal(formatUnits(1), "1 unit");
    assert.equal(formatUnits(12), "12 units");
  });

  it("maps every route status to a label and badge tone", () => {
    assert.deepEqual(getRouteStatusDisplay("COMPLETED"), { label: "Completed", tone: "success" });
    assert.deepEqual(getRouteStatusDisplay("IN_PROGRESS"), { label: "In Progress", tone: "info" });
    assert.deepEqual(getRouteStatusDisplay("NOT_STARTED"), { label: "Not Started", tone: "neutral" });
    assert.deepEqual(getRouteStatusDisplay("AUTO_CLOSED"), { label: "Auto-Closed · 11:30 PM", tone: "warning" });
    assert.deepEqual(getRouteStatusDisplay("NO_ROUTE"), { label: "No Route", tone: "neutral" });
  });
});
