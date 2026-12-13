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

/** Monotonic time since the clock's last commit; 0 when the reading is older, restarted or malformed. */
const sinceLastCommit = (clock: TrackerClock, nowMonotonicMs: number): number =>
  Number.isFinite(nowMonotonicMs) ? Math.max(0, nowMonotonicMs - clock.lastMonotonicMs) : 0;

/** Read-only projection of the tracker timeline to `nowMonotonicMs` (UI countdowns between engine steps). */
export const projectElapsedMs = (clock: TrackerClock, nowMonotonicMs: number): number => clock.elapsedMs + sinceLastCommit(clock, nowMonotonicMs);

/** Read-only projection of the wall clock to `nowMonotonicMs`, anchored on the last committed reading. */
export const projectWallMs = (clock: TrackerClock, nowMonotonicMs: number): number => clock.lastTimestampMs + sinceLastCommit(clock, nowMonotonicMs);

export const isValidTick = (tick: ClockTick): boolean => Number.isFinite(tick.timestampMs) && Number.isFinite(tick.monotonicMs);
