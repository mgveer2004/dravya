import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MrProfileTarget } from "@dravya/shared";
import { ApiError, NetworkError } from "../src/api/errors";
import {
  applySavedTarget,
  classifyProfileMonth,
  currentIstMonth,
  describeProfileLoadError,
  describeTargetSaveError,
  describeTargetState,
  EOD_FALLBACK_SUMMARY,
  formatJoinedDate,
  formatMailtoUrl,
  formatMonthLabel,
  formatPlannedHit,
  formatTelUrl,
  formatTodayEodSummary,
  formatVisitSplit,
  isMrId,
  isUnchangedPobTarget,
  lastDayOfMonth,
  monthDateRange,
  monthWindowBounds,
  parsePobTargetInput,
  pobTargetInputValue,
  profileMonthNav,
  targetProgress,
  type ProfileMonthKind,
} from "../src/features/asm/asm-mr-profile";

const TODAY = "2026-12-21";

const target = (over: Partial<MrProfileTarget> = {}): MrProfileTarget => ({
  month_year: "2026-12",
  pob_target: 75000,
  doctor_call_target: 0,
  chemist_call_target: 0,
  edit_count: 1,
  max_edits: 3,
  edits_remaining: 2,
  set_by_name: "Ravi Kumar",
  updated_at: "2026-12-01T04:00:00.000Z",
  ...over,
});

describe("MR Profile month window", () => {
  it("spans 12 read-only months back to the next IST month", () => {
    assert.equal(currentIstMonth(TODAY), "2026-12");
    assert.deepEqual(monthWindowBounds(TODAY), { minMonth: "2025-12", currentMonth: "2026-12", maxMonth: "2027-01" });
    assert.deepEqual(monthWindowBounds("2027-01-01"), { minMonth: "2026-01", currentMonth: "2027-01", maxMonth: "2027-02" });
  });

  it("runs the current month to today and every other month to its last day", () => {
    assert.deepEqual(monthDateRange("2026-12", TODAY), { from: "2026-12-01", to: "2026-12-21" });
    assert.deepEqual(monthDateRange("2026-11", TODAY), { from: "2026-11-01", to: "2026-11-30" });
    assert.deepEqual(monthDateRange("2026-10", TODAY), { from: "2026-10-01", to: "2026-10-31" });
    assert.deepEqual(monthDateRange("2026-02", TODAY), { from: "2026-02-01", to: "2026-02-28" });
    assert.deepEqual(monthDateRange("2027-01", TODAY), { from: "2027-01-01", to: "2027-01-31" }, "next month covers the whole month");
    assert.deepEqual(monthDateRange("2028-02", "2028-01-15"), { from: "2028-02-01", to: "2028-02-29" }, "leap-year February");
    assert.equal(lastDayOfMonth("2000-02"), "2000-02-29");
    assert.equal(lastDayOfMonth("2100-02"), "2100-02-28");
    assert.equal(lastDayOfMonth("2027-04"), "2027-04-30");
  });

  it("classifies past, current and next months", () => {
    assert.equal(classifyProfileMonth("2026-11", TODAY), "PAST");
    assert.equal(classifyProfileMonth("2025-12", TODAY), "PAST");
    assert.equal(classifyProfileMonth("2026-12", TODAY), "CURRENT");
    assert.equal(classifyProfileMonth("2027-01", TODAY), "NEXT");
  });

  it("labels months and stops the switcher at both ends", () => {
    assert.equal(formatMonthLabel("2026-12"), "Dec 2026");
    assert.equal(formatMonthLabel("2027-01"), "Jan 2027");

    const current = profileMonthNav("2026-12", TODAY);
    assert.deepEqual(current, { monthYear: "2026-12", label: "Dec 2026", kind: "CURRENT", chipLabel: "MTD", canGoOlder: true, canGoNewer: true });
    const next = profileMonthNav("2027-01", TODAY);
    assert.equal(next.chipLabel, "Upcoming");
    assert.equal(next.canGoNewer, false);
    const oldest = profileMonthNav("2025-12", TODAY);
    assert.equal(oldest.chipLabel, "Closed");
    assert.equal(oldest.canGoOlder, false);
    assert.equal(oldest.canGoNewer, true);
    assert.equal(profileMonthNav("2020-01", TODAY).monthYear, "2025-12", "clamped to the oldest month");
    assert.equal(profileMonthNav("2030-01", TODAY).monthYear, "2027-01", "clamped to next month");
  });
});

describe("MR Profile target governance", () => {
  it("a past month is read-only whatever its edit budget and never reads as edits used", () => {
    for (const t of [target({ edits_remaining: 0, edit_count: 3 }), target({ edits_remaining: 2 }), null]) {
      const state = describeTargetState(t, "PAST");
      assert.equal(state.canEdit, false);
      assert.equal(state.mode, "READ_ONLY_PAST");
      assert.equal(state.ctaLabel, null);
      assert.doesNotMatch(JSON.stringify(state), /edits used|edits left/);
      assert.equal(state.badgeLabel, t ? "Past month · Read-only" : "No target set");
    }
  });

  for (const kind of ["CURRENT", "NEXT"] as const satisfies readonly ProfileMonthKind[]) {
    it(`${kind}: unset, editable and locked targets`, () => {
      const unset = describeTargetState(null, kind);
      assert.equal(unset.mode, "UNSET");
      assert.equal(unset.canEdit, true);
      assert.equal(unset.ctaLabel, "+ Set POB Target");
      assert.equal(unset.helperText, "Up to 3 edits allowed once set");
      assert.equal(describeTargetState(undefined, kind).mode, "UNSET");

      const editable = describeTargetState(target({ edits_remaining: 2 }), kind);
      assert.equal(editable.mode, "EDITABLE");
      assert.equal(editable.canEdit, true);
      assert.equal(editable.ctaLabel, "Edit Target");
      assert.equal(editable.helperText, "2 edits left");
      assert.equal(describeTargetState(target({ edits_remaining: 1, edit_count: 2 }), kind).helperText, "1 edit left");

      const locked = describeTargetState(target({ edits_remaining: 0, edit_count: 3 }), kind);
      assert.equal(locked.mode, "LOCKED");
      assert.equal(locked.canEdit, false);
      assert.equal(locked.ctaLabel, null);
      assert.equal(locked.badgeLabel, "Target locked · 3/3 edits used");
    });
  }

  it("computes achievement only against a positive target", () => {
    assert.deepEqual(targetProgress({ pob_total_inr: 9750 }, target()), { achievementPct: 13, progressRatio: 0.13 });
    assert.deepEqual(targetProgress({ pob_total_inr: 90000 }, target()), { achievementPct: 120, progressRatio: 1 });
    assert.deepEqual(targetProgress({ pob_total_inr: 500 }, target({ pob_target: 0 })), { achievementPct: null, progressRatio: 0 });
    assert.deepEqual(targetProgress({ pob_total_inr: 500 }, null), { achievementPct: null, progressRatio: 0 });
  });

  it("rebuilds the cached target from a save until the refetch lands", () => {
    const saved = { mrUserId: "00000000-0000-4000-8000-000000000001", monthYear: "2026-12", pobTarget: 80000, doctorCallTarget: 0, chemistCallTarget: 0, setByName: "Ravi Kumar", editCount: 2 };
    const next = applySavedTarget(target(), saved, "2026-12-21T05:00:00.000Z");
    assert.equal(next.pob_target, 80000);
    assert.equal(next.edit_count, 2);
    assert.equal(next.edits_remaining, 1);
    assert.equal(next.max_edits, 3);
    assert.equal(next.updated_at, "2026-12-21T05:00:00.000Z");
    const created = applySavedTarget(null, { ...saved, editCount: 0 }, "2026-12-21T05:00:00.000Z");
    assert.equal(created.edits_remaining, 3);
    const withoutCount = { mrUserId: saved.mrUserId, monthYear: "2026-12", pobTarget: 1, doctorCallTarget: 0, chemistCallTarget: 0, setByName: "Ravi Kumar" };
    assert.equal(applySavedTarget(null, withoutCount, "x").edits_remaining, 3, "a body without editCount counts as a fresh target");
  });
});

describe("POB target input", () => {
  it("accepts rupee amounts with grouping, symbol and up to 2 decimals", () => {
    assert.deepEqual(parsePobTargetInput("75000"), { ok: true, value: 75000 });
    assert.deepEqual(parsePobTargetInput("75,000"), { ok: true, value: 75000 });
    assert.deepEqual(parsePobTargetInput("₹75,000.50"), { ok: true, value: 75000.5 });
    assert.deepEqual(parsePobTargetInput(" ₹ 1,00,000 "), { ok: true, value: 100000 });
    assert.deepEqual(parsePobTargetInput("0"), { ok: true, value: 0 });
    assert.deepEqual(parsePobTargetInput("9999999999.99"), { ok: true, value: 9_999_999_999.99 });
  });

  it("rejects blanks, negatives, non-numbers, more than 2 decimals and amounts over the cap", () => {
    for (const raw of ["", "   ", "₹", "-5", "-75,000", "NaN", "abc", "1e5", "75000.123", "1.2.3", "10000000000"]) {
      const result = parsePobTargetInput(raw);
      assert.equal(result.ok, false, raw);
      if (!result.ok) assert.ok(result.error.length > 0, raw);
    }
    const negative = parsePobTargetInput("-5");
    assert.equal(negative.ok === false && negative.error, "The target can't be negative.");
    const decimals = parsePobTargetInput("75000.123");
    assert.equal(decimals.ok === false && decimals.error, "Use at most 2 decimal places.");
  });

  it("treats the same rupees and paise as unchanged", () => {
    assert.equal(isUnchangedPobTarget(75000, 75000.0), true);
    assert.equal(isUnchangedPobTarget(75000.004, 75000), true);
    assert.equal(isUnchangedPobTarget(75000.01, 75000), false);
    assert.equal(isUnchangedPobTarget(75000, null), false);
    assert.equal(isUnchangedPobTarget(0, undefined), false);
    assert.equal(pobTargetInputValue(75000), "75000");
    assert.equal(pobTargetInputValue(75000.5), "75000.50");
    assert.equal(pobTargetInputValue(null), "");
  });

  it("maps server and network failures to plain language", () => {
    assert.equal(describeTargetSaveError(new ApiError(409, "TARGET_EDIT_LIMIT_REACHED")), "All 3 edits for this month have been used.");
    assert.equal(describeTargetSaveError(new ApiError(400, "TARGET_MONTH_NOT_EDITABLE")), "Only the current or next month can be edited.");
    assert.match(describeTargetSaveError(new NetworkError(false)), /No connection/);
    assert.match(describeTargetSaveError(new NetworkError(true)), /timed out/);
    assert.match(describeTargetSaveError(new ApiError(403, "FORBIDDEN")), /your team/);
    assert.match(describeTargetSaveError(new Error("boom")), /try again/);
  });
});

describe("MR Profile formatting", () => {
  it("formats the joined date on the IST calendar day", () => {
    assert.equal(formatJoinedDate("2026-08-14T04:00:00.000Z"), "14 Aug 2026");
    assert.equal(formatJoinedDate("2026-08-13T20:00:00.000Z"), "14 Aug 2026", "01:30 IST is already the 14th");
    assert.equal(formatJoinedDate("not a date"), "—");
  });

  it("builds only safe tel: and mailto: links", () => {
    assert.equal(formatTelUrl("+91 98450 12345"), "tel:+919845012345");
    assert.equal(formatTelUrl("98450-12345"), "tel:9845012345");
    for (const blank of ["", "   ", null, undefined, "abc"]) assert.equal(formatTelUrl(blank), null);
    assert.equal(formatMailtoUrl(" asha.rao@dravya.in "), "mailto:asha.rao@dravya.in");
    for (const bad of ["", "  ", null, undefined, "asha@dravya.in?cc=x@y.in", "not-an-email"]) assert.equal(formatMailtoUrl(bad), null);
  });

  it("formats the monthly KPI strip and today's EOD line", () => {
    assert.equal(formatVisitSplit({ doctors_met: 12, chemists_met: 4 }), "12 Dr · 4 Ch");
    assert.equal(formatPlannedHit({ planned_targets: 40, planned_completed: 30 }), "75% hit");
    assert.equal(formatPlannedHit({ planned_targets: 0, planned_completed: 0 }), "No plan");
    assert.match(formatTodayEodSummary({ met: 0, planned: 7, pobTotalInr: 0 }), /^Today: 0 \/ 7 planned · ₹\s?0 POB$/);
    assert.equal(formatTodayEodSummary({ met: 2, planned: 0, pobTotalInr: null }), "Today: No visits planned");
    assert.equal(formatTodayEodSummary(null), EOD_FALLBACK_SUMMARY);
  });

  it("validates route ids and explains load failures", () => {
    assert.equal(isMrId("00000000-0000-4000-8000-000000000001"), true);
    assert.equal(isMrId(""), false);
    assert.equal(isMrId("../etc"), false);
    assert.deepEqual(describeProfileLoadError(new ApiError(404, "MR_NOT_FOUND")), { title: "MR not found", message: "This MR is no longer on your team.", canRetry: false });
    assert.equal(describeProfileLoadError(new NetworkError(false)).canRetry, true);
    assert.equal(describeProfileLoadError(new ApiError(500, "INTERNAL")).canRetry, true);
  });
});
