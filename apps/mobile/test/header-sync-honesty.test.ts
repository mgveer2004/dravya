import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SYNC_ERROR_CODES } from "@dravya/shared";
import { resolveHeaderSync } from "../src/features/home/header-sync";
import { isRetryableFailure } from "../src/features/sync/sync-issues-model";

const rejected = (failedCode: string | null, failed = 1) => resolveHeaderSync({ pending: 0, pendingGps: 0, isOnline: true, failed, failedCode });

describe("Sync failed banner matches the Sync Status card", () => {
  it("a retryable rejection (INTERNAL_ERROR / ROUTE_NOT_STARTED) offers Refresh Now as a retry", () => {
    for (const code of ["INTERNAL_ERROR", "ROUTE_NOT_STARTED"]) {
      const banner = rejected(code);
      assert.equal(banner.label, "Sync failed");
      assert.equal(banner.detail, `1 record could not be sent (${code}). Tap Refresh Now to retry.`);
    }
  });

  it("a permanent NOT_FOUND rejection never claims a retry will send it", () => {
    const banner = rejected("NOT_FOUND", 2);
    assert.equal(banner.label, "Sync failed · 2");
    assert.doesNotMatch(banner.detail, /Tap Refresh Now to retry/);
    assert.equal(
      banner.detail,
      "2 records rejected by the server (NOT_FOUND). Open Sync Status to inspect, or tap Refresh Now to update today's route.",
    );
  });

  it("promises a retry for exactly the codes the Sync Status card can retry", () => {
    for (const code of SYNC_ERROR_CODES) {
      assert.equal(/Tap Refresh Now to retry/.test(rejected(code).detail), isRetryableFailure(code), code);
    }
    assert.doesNotMatch(rejected(null).detail, /Tap Refresh Now to retry/, "an unknown rejection is not promised a retry");
  });
});
