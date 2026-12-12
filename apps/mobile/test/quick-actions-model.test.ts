import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveQuickActionDots } from "../src/features/home/quick-actions-model";

describe("resolveQuickActionDots", () => {
  it("shows no crimson dots when nothing needs attention", () => {
    assert.deepEqual(resolveQuickActionDots({ plannerHasEvent: false, eodPending: false }), { planner: false, eod: false });
  });

  it("marks My Planner only when an event is scheduled today", () => {
    assert.deepEqual(resolveQuickActionDots({ plannerHasEvent: true, eodPending: false }), { planner: true, eod: false });
  });

  it("marks EOD Reports only while today's report is pending", () => {
    assert.deepEqual(resolveQuickActionDots({ plannerHasEvent: false, eodPending: true }), { planner: false, eod: true });
  });
});
