import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { trackerRuntime } from "../../services/runtime";
import type { TrackerConfig } from "./config";
import { expoDeviceClock } from "./expo-adapters";
import { selectDisplayedTracker } from "./route-lifecycle";
import type { TrackerSnapshot } from "./runtime";
import type { TrackerEvent, TrackerState } from "./types";

/** A runtime snapshot plus the monotonic reading taken when it was published (the "now" its countdowns project to). */
export type TrackerReading = { snapshot: TrackerSnapshot; nowMonotonicMs: number };

const MODAL_HUB_TICK_MS = 1000;

let cached: TrackerReading | null = null;

/** Stable per published snapshot, as useSyncExternalStore requires. */
function readTracker(): TrackerReading {
  const snapshot = trackerRuntime.getSnapshot();
  if (cached?.snapshot !== snapshot) cached = { snapshot, nowMonotonicMs: expoDeviceClock.now().monotonicMs };
  return cached;
}

export function useTrackerSnapshot(): TrackerReading {
  return useSyncExternalStore(trackerRuntime.subscribe, readTracker, readTracker);
}

export type TrackerView = {
  state: TrackerState | null;
  config: TrackerConfig;
  nowMonotonicMs: number;
  /** False only until the first persisted read finished (never flash "no route" while SQLite is still loading). */
  hydrated: boolean;
};

/**
 * The live route as a screen should render it. Before the runtime's first publish, one SQLite read fills the gap.
 * After a publish, the snapshot is the only source — a stale read must not put a cleared route back on screen.
 */
export function useTrackerView(): TrackerView {
  const { snapshot, nowMonotonicMs } = useTrackerSnapshot();
  const [persisted, setPersisted] = useState<{ state: TrackerState | null; config: TrackerConfig } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void trackerRuntime
      .readTracking()
      .then((read) => {
        if (!cancelled) setPersisted(read);
      })
      .catch(() => {
        if (!cancelled) setPersisted({ state: null, config: trackerRuntime.getSnapshot().config });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const displayed = selectDisplayedTracker(snapshot, persisted);
  return { state: displayed.state, config: displayed.config, nowMonotonicMs, hydrated: displayed.hydrated };
}

/**
 * While the Modal Hub is open, moves the doorstep clocks once a second so an indoor 60-second countdown keeps going
 * with dead GPS. Stops the moment the hub closes or unmounts; never queues a tick behind a slow one. It never sets
 * React state: a tick re-renders the screen only when the runtime publishes a real change (dwell unlock, alert).
 */
export function useModalHubClockTick(isOpen: boolean): void {
  useEffect(() => {
    if (!isOpen) return;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void trackerRuntime
        .handleClockTick()
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    }, MODAL_HUB_TICK_MS);
    return () => clearInterval(timer);
  }, [isOpen]);
}

/**
 * Calls `onEvents` once per engine transition that produced events. A republished snapshot (End Route republishes
 * its last events) is recognised by identity and skipped, so a toast never fires twice.
 */
export function useTrackerEvents(onEvents: (events: readonly TrackerEvent[], state: TrackerState | null) => void): void {
  const latest = useRef(onEvents);
  useEffect(() => {
    latest.current = onEvents;
  });
  useEffect(() => {
    let seen = trackerRuntime.getSnapshot().lastEvents;
    return trackerRuntime.subscribe(() => {
      const { lastEvents, state } = trackerRuntime.getSnapshot();
      if (lastEvents === seen) return;
      seen = lastEvents;
      if (lastEvents.length > 0) latest.current(lastEvents, state);
    });
  }, []);
}
