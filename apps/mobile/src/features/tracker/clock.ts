import type { ClockTick, TrackerClock, TrackerTime } from "./types";

export function createTrackerClock(timestampMs: number, monotonicMs: number): TrackerClock {
  return { elapsedMs: 0, lastMonotonicMs: monotonicMs, lastTimestampMs: timestampMs };
}

/**
 * Moves the tracker timeline forward by the monotonic delta, so editing the phone clock cannot shorten a dwell or an
 * alert clock. When the monotonic source went backwards (reboot / app restart), the wall-clock delta is used once,
 * never negative, and the clock re-anchors on the new monotonic origin.
 */
export function advanceTrackerClock(clock: TrackerClock, tick: ClockTick): TrackerTime {
  const monotonicDelta = tick.monotonicMs - clock.lastMonotonicMs;
  const delta = monotonicDelta >= 0 ? monotonicDelta : Math.max(0, tick.timestampMs - clock.lastTimestampMs);
  clock.elapsedMs += delta;
  clock.lastMonotonicMs = tick.monotonicMs;
  clock.lastTimestampMs = tick.timestampMs;
  return { elapsedMs: clock.elapsedMs, wallMs: tick.timestampMs };
}

export const elapsedBetween = (from: TrackerTime, to: TrackerTime): number => to.elapsedMs - from.elapsedMs;

export const isValidTick = (tick: ClockTick): boolean => Number.isFinite(tick.timestampMs) && Number.isFinite(tick.monotonicMs);
