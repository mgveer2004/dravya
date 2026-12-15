import type { FixSubscription, LocationHardwareAdapter } from "./adapters";
import type { TrackerConfig } from "./config";
import { isValidFix } from "./geo";
import { evaluateSniperPing, SNIPER_MESSAGES, type SniperEvaluation } from "./sniper";
import { getActiveStop } from "./state-queries";
import type { LocationPing, TrackerState } from "./types";

export class SniperAbortedError extends Error {
  constructor() {
    super("Sniper Ping cancelled.");
    this.name = "SniperAbortedError";
  }
}

/** The slice of TrackerRuntime the Sniper Ping needs (kept narrow so tests can hand in a fake). */
export type SniperRuntime = {
  readonly location: Pick<LocationHardwareAdapter, "watchHighAccuracy">;
  readTracking(): Promise<{ state: TrackerState | null; config: TrackerConfig }>;
};

export type SniperRunResult = {
  evaluation: SniperEvaluation;
  /** The fix that was evaluated (sharp, best weak, or mocked); null when none arrived before the timeout. */
  fix: LocationPing | null;
};

const notActive: SniperEvaluation = { allowed: false, mode: null, code: "NOT_ACTIVE", reason: SNIPER_MESSAGES.NOT_ACTIVE, distanceM: null };

const isOpenOnPin = (state: TrackerState, pinId: string, entityId: string): boolean =>
  getActiveStop(state)?.entities.some((entity) => entity.entityId === entityId && entity.pinId === pinId && entity.outcome === null) === true;

/**
 * Collects the submit-time fix: the first sharp (≤ accuracy bar) fix ends the wait at once (mocked included — the
 * payload flags gpsMocked and the server quarantines silently), weaker fixes are kept (best accuracy wins) until timeout.
 */
async function collectSniperFix(location: SniperRuntime["location"], config: TrackerConfig, signal?: AbortSignal): Promise<LocationPing | null> {
  if (signal?.aborted) throw new SniperAbortedError();
  let best: LocationPing | null = null;
  let settle: (fix: LocationPing | null) => void = () => undefined;
  let abort: (err: Error) => void = () => undefined;
  const done = new Promise<LocationPing | null>((resolve, reject) => {
    settle = resolve;
    abort = reject;
  });
  done.catch(() => undefined);

  const onFix = (fix: LocationPing) => {
    if (fix.mocked) return settle(fix);
    if (!isValidFix(fix)) return;
    if (fix.accuracyM <= config.accuracyBarM) return settle(fix);
    if (!best || fix.accuracyM < best.accuracyM) best = fix;
  };
  const onAbort = () => abort(new SniperAbortedError());
  const timer = setTimeout(() => settle(best), config.sniperPingTimeoutSec * 1000);
  signal?.addEventListener("abort", onAbort);

  let subscription: FixSubscription | null = null;
  try {
    try {
      subscription = await location.watchHighAccuracy(onFix);
    } catch {
      // GPS could not start: same as no fix at all, so the watermark decides.
      settle(best);
    }
    return await done;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    subscription?.remove();
  }
}

/**
 * Submit-time Sniper Ping for one entity (Master Guide §10): waits up to sniper_ping_timeout_sec for a high-accuracy
 * fix, then evaluates it against the latest persisted route state. Never starts GPS for a visit that cannot be
 * submitted (not on the active stop, already finished, or still dwell-locked). Aborting the signal stops listening
 * and rejects with SniperAbortedError.
 */
export async function runSniperPingForEntity(
  runtime: SniperRuntime,
  pinId: string,
  entityId: string,
  options: { signal?: AbortSignal } = {},
): Promise<SniperRunResult> {
  if (options.signal?.aborted) throw new SniperAbortedError();
  const before = await runtime.readTracking();
  if (!before.state || !isOpenOnPin(before.state, pinId, entityId)) return { evaluation: notActive, fix: null };
  const gate = evaluateSniperPing(before.state, pinId, null, before.config);
  if (!gate.allowed && (gate.code === "NOT_ACTIVE" || gate.code === "DWELL_LOCKED")) return { evaluation: gate, fix: null };

  const fix = await collectSniperFix(runtime.location, before.config, options.signal);

  const after = await runtime.readTracking();
  if (!after.state || !isOpenOnPin(after.state, pinId, entityId)) return { evaluation: notActive, fix };
  return { evaluation: evaluateSniperPing(after.state, pinId, fix, after.config), fix };
}
