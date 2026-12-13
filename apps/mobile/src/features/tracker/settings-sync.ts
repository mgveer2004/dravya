import type { Endpoints } from "../../api/endpoints";
import { ResponseContractError } from "../../api/errors";
import { isServerUnreachable } from "../../api/resilience";
import type { SqlDatabase } from "../../storage/sql";
import { loadTrackerConfig, saveTrackingSettings } from "../../storage/tracker-state";
import type { TrackerConfig } from "./config";

export type TrackerConfigSyncResult = {
  /** NETWORK: fresh values were cached. FALLBACK: the previously cached values (or the seed defaults) stay in force. */
  source: "NETWORK" | "FALLBACK";
  config: TrackerConfig;
};

/**
 * Pulls the live system_settings into app_meta so loadTrackerConfig (and every engine step after it) uses them.
 * Offline, a 5xx or a malformed body keeps the cached / default thresholds; auth failures still propagate.
 */
export async function syncTrackerConfig(
  endpoints: Pick<Endpoints, "getTrackingSettings">,
  db: SqlDatabase,
  now: () => Date = () => new Date(),
): Promise<TrackerConfigSyncResult> {
  try {
    const { items } = await endpoints.getTrackingSettings();
    await saveTrackingSettings(db, items, now());
    return { source: "NETWORK", config: await loadTrackerConfig(db) };
  } catch (err) {
    if (!isServerUnreachable(err) && !(err instanceof ResponseContractError)) throw err;
    return { source: "FALLBACK", config: await loadTrackerConfig(db) };
  }
}
