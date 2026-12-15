import type { TrackerConfig } from "./config";
import { distanceToPinM, isValidFix } from "./geo";
import { findPin, getActiveStop, unresolvedOnPin } from "./state-queries";
import type { SniperPing, TrackerState, Watermark } from "./types";

export const SNIPER_MESSAGES = {
  NOT_ACTIVE: "This visit is not part of the active stop.",
  DWELL_LOCKED: "Walk to the door to unlock this form.",
  TOO_FAR: "You must be at the clinic/chemist to submit. Please return to the doorstep.",
  WATERMARK_EXPIRED: "Watermark expired because you left the area. Please return to the clinic doorstep to submit.",
} as const;

export type SniperBlockCode = keyof typeof SNIPER_MESSAGES;

export type SniperEvaluation =
  | { allowed: true; mode: "ON_SITE"; distanceM: number; watermark: null }
  | { allowed: true; mode: "SUBMITTED_VIA_WATERMARK"; distanceM: number | null; watermark: Watermark }
  | { allowed: false; mode: null; code: SniperBlockCode; reason: string; distanceM: number | null };

const block = (code: SniperBlockCode, distance: number | null = null): SniperEvaluation => ({
  allowed: false,
  mode: null,
  code,
  reason: SNIPER_MESSAGES[code],
  distanceM: distance,
});

/**
 * Submit-time doorstep check for one pin (Master Guide §10). Pure: the caller records the outcome with resolveEntity.
 * A sharp fix decides on its own (inside the doorstep radius = ON_SITE, outside = hard block even with a watermark);
 * a weak fix or a timeout falls back to the pin's watermark.
 *
 * A mocked fix is evaluated the same way (never blocked here): VISIT_SUBMISSION.gpsMocked rides silently and the
 * server quarantines the visit. Directory pin capture still rejects mocked locations separately.
 */
export function evaluateSniperPing(state: TrackerState, pinId: string, sniperPing: SniperPing, config: TrackerConfig): SniperEvaluation {
  const stop = state.status === "TRACKING" ? getActiveStop(state) : null;
  const pin = stop ? findPin(stop, pinId) : null;
  const pinState = state.pins[pinId];
  if (!stop || !pin || !pinState || unresolvedOnPin(stop, pinId).length === 0) return block("NOT_ACTIVE");
  if (!pinState.dwellUnlocked) return block("DWELL_LOCKED");

  const fix = sniperPing && isValidFix(sniperPing) ? sniperPing : null;
  const distance = fix ? distanceToPinM(fix, pin) : null;

  if (fix && distance !== null && fix.accuracyM <= config.accuracyBarM) {
    return distance <= config.doorstepRadiusM
      ? { allowed: true, mode: "ON_SITE", distanceM: distance, watermark: null }
      : block("TOO_FAR", distance);
  }
  if (pinState.watermark) {
    return { allowed: true, mode: "SUBMITTED_VIA_WATERMARK", distanceM: distance, watermark: pinState.watermark };
  }
  return block("WATERMARK_EXPIRED", distance);
}
