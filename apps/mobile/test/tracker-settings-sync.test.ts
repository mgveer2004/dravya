import type { TrackingSettingsResponse } from "@dravya/shared";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, NetworkError, ResponseContractError, SessionExpiredError } from "../src/api/errors";
import { DEFAULT_TRACKER_CONFIG } from "../src/features/tracker/config";
import { syncTrackerConfig } from "../src/features/tracker/settings-sync";
import { plan, stop } from "./support/home-fixtures";
import { BASE, doctorAt } from "./support/tracker-fixtures";
import { createRuntimeHarness, freshTrackerDb } from "./support/tracker-hardware";

const setting = (key: string, value: number) => ({ key, value, description: "", updated_at: "2026-12-01T00:00:00.000Z" });

const serving = (items: TrackingSettingsResponse["items"]) => ({ getTrackingSettings: async () => ({ items }) });
const failing = (err: Error) => ({
  getTrackingSettings: async (): Promise<TrackingSettingsResponse> => {
    throw err;
  },
});

describe("syncTrackerConfig (GET /api/tracking-settings → app_meta)", () => {
  it("caches the live values so loadTrackerConfig uses them", async () => {
    const db = await freshTrackerDb();
    const result = await syncTrackerConfig(
      serving([setting("arrival_radius_android_m", 150), setting("heartbeat_android_min", 4), setting("sniper_ping_timeout_sec", 12)]),
      db,
    );
    assert.equal(result.source, "NETWORK");
    assert.equal(result.config.arrivalRadiusAndroidM, 150);
    assert.equal(result.config.heartbeatAndroidMin, 4);
    assert.equal(result.config.sniperPingTimeoutSec, 12);
    assert.equal(result.config.doorstepRadiusM, DEFAULT_TRACKER_CONFIG.doorstepRadiusM);
  });

  it("offline, on a 5xx or a malformed body, keeps the cached values (or the defaults when nothing was cached)", async () => {
    const db = await freshTrackerDb();
    assert.deepEqual(await syncTrackerConfig(failing(new NetworkError(false)), db), { source: "FALLBACK", config: DEFAULT_TRACKER_CONFIG });

    await syncTrackerConfig(serving([setting("leave_radius_m", 300)]), db);
    for (const err of [new NetworkError(true), new ApiError(503, "UNAVAILABLE"), new ResponseContractError("/api/tracking-settings")]) {
      const result = await syncTrackerConfig(failing(err), db);
      assert.equal(result.source, "FALLBACK");
      assert.equal(result.config.leaveRadiusM, 300);
    }
  });

  it("lets auth failures propagate (the API client already handled the sign-out)", async () => {
    await assert.rejects(syncTrackerConfig(failing(new SessionExpiredError()), await freshTrackerDb()), SessionExpiredError);
  });

  it("a synced arrival radius drives the geofence the runtime arms", async () => {
    const h = await createRuntimeHarness();
    await syncTrackerConfig(serving([setting("arrival_radius_android_m", 140), setting("tracking_distance_filter_m", 25)]), h.db);
    await h.runtime.startRoute(plan([stop(1, [doctorAt(BASE)])]));
    assert.equal(h.location.armed[0]?.radiusM, 140);
    assert.deepEqual(h.location.continuous, { distanceFilterM: 25 });
  });
});
