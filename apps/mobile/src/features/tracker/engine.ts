import type { DevicePlatform } from "@dravya/shared";
import type { RoutePlan } from "../../api/read-models";
import { advanceTrackerClock, createTrackerClock, elapsedBetween, isValidTick } from "./clock";
import { arrivalRadiusM, MAX_COARSE_ACCURACY_M, watermarkExpiryM, type TrackerConfig } from "./config";
import { distanceToPinM, isValidFix } from "./geo";
import { buildTrackerStops } from "./route-stops";
import { getActiveStop, unresolvedEntities, unresolvedOnPin } from "./state-queries";
import {
  TRACKER_STATE_VERSION,
  type ClockTick,
  type LastFix,
  type LocationPing,
  type PinState,
  type ResolveOutcome,
  type StopStatus,
  type TrackerEvent,
  type TrackerPin,
  type TrackerState,
  type TrackerStep,
  type TrackerStop,
  type TrackerTime,
} from "./types";

export { evaluateSniperPing } from "./sniper";

/**
 * Live Route Tracker engine (Master Guide §5–§11): one pure state machine. Every function returns a new state plus the
 * events it produced; the input state is never mutated. Only the first unresolved stop is armed, and every doorstep,
 * watermark and alert clock is keyed by pinId.
 */

/** Same cap as the MR_DIVERTED sync payload. */
export const DIVERT_REASON_MAX_LENGTH = 500;

export type TrackerInputErrorCode =
  | "ROUTE_ENDED"
  | "NO_ACTIVE_STOP"
  | "ENTITY_NOT_ACTIVE"
  | "ENTITY_ALREADY_RESOLVED"
  | "DWELL_LOCKED"
  | "DIVERT_REASON_REQUIRED"
  | "DIVERT_REASON_TOO_LONG";

export class TrackerInputError extends Error {
  constructor(
    readonly code: TrackerInputErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TrackerInputError";
  }
}

const clone = (state: TrackerState): TrackerState => JSON.parse(JSON.stringify(state)) as TrackerState;
const unchanged = (state: TrackerState): TrackerStep => ({ nextState: state, events: [] });

const freshPinState = (): PinState => ({
  dwellStartedAt: null,
  dwellUnlocked: false,
  watermark: null,
  engaged: false,
  yellowStartedAt: null,
  yellowAlerted: false,
  redStartedAt: null,
  lastDistanceM: null,
});

/** A user action carries only wall time; it happens "now" on the tracker timeline. */
const actionTime = (state: TrackerState, nowMs: number): TrackerTime => ({ elapsedMs: state.clock.elapsedMs, wallMs: nowMs });

const fixSnapshot = (fix: LastFix | null) => (fix ? { lat: fix.lat, lng: fix.lng, accuracyM: fix.accuracyM } : null);

const clearAlertClocks = (pinState: PinState) => {
  pinState.yellowStartedAt = null;
  pinState.redStartedAt = null;
};

/* -------------------------------------------------------------------------- */
/* Stop arming                                                                */
/* -------------------------------------------------------------------------- */

/** Arms the first stop that still has an unresolved entity; every other pin stays disarmed. */
function armNextStop(state: TrackerState, at: TrackerTime, events: TrackerEvent[]): void {
  const next = state.stops.find((stop) => unresolvedEntities(stop).length > 0) ?? null;
  state.activeStopId = next?.stopId ?? null;
  state.pins = {};
  if (!next) return;
  for (const pin of next.pins) state.pins[pin.pinId] = freshPinState();
  events.push({ type: "STOP_ARMED", atMs: at.wallMs, stopId: next.stopId });
}

function finishStopIfDone(state: TrackerState, stop: TrackerStop, closedAs: StopStatus, at: TrackerTime, events: TrackerEvent[]): void {
  if (unresolvedEntities(stop).length > 0) return;
  stop.status = closedAs;
  armNextStop(state, at, events);
}

/* -------------------------------------------------------------------------- */
/* Timers (dwell unlock, yellow, red)                                         */
/* -------------------------------------------------------------------------- */

function runTimers(state: TrackerState, now: TrackerTime, config: TrackerConfig, events: TrackerEvent[]): void {
  const stop = getActiveStop(state);
  if (!stop || stop.status !== "ARRIVED") return;
  const fix = fixSnapshot(state.lastFix);

  for (const pin of stop.pins) {
    const pinState = state.pins[pin.pinId];
    const open = unresolvedOnPin(stop, pin.pinId);
    if (!pinState) continue;
    if (open.length === 0) {
      clearAlertClocks(pinState);
      continue;
    }
    const base = { atMs: now.wallMs, stopId: stop.stopId, pinId: pin.pinId };

    if (pinState.dwellStartedAt && !pinState.dwellUnlocked && elapsedBetween(pinState.dwellStartedAt, now) >= config.doorstepDwellSec * 1000) {
      pinState.dwellUnlocked = true;
      events.push({ ...base, type: "DWELL_UNLOCKED", entityIds: open.map((entity) => entity.entityId) });
    }

    if (pinState.yellowStartedAt && elapsedBetween(pinState.yellowStartedAt, now) >= config.yellowZoneMinutes * 60_000) {
      for (const entity of open) {
        events.push({
          ...base,
          type: "YELLOW_ALERT",
          entityId: entity.entityId,
          grayZoneStartedAtMs: pinState.yellowStartedAt.wallMs,
          distanceM: pinState.lastDistanceM,
          fix,
        });
      }
      pinState.yellowAlerted = true;
      pinState.yellowStartedAt = null;
    }

    if (pinState.redStartedAt && elapsedBetween(pinState.redStartedAt, now) >= config.leaveDurationSec * 1000) {
      for (const entity of open) {
        entity.outcome = "LEFT_WITHOUT_SUBMIT";
        entity.resolvedAtMs = now.wallMs;
        events.push({
          ...base,
          type: "LEFT_WITHOUT_SUBMIT",
          entityId: entity.entityId,
          arrivedAtMs: stop.arrivedAt?.wallMs ?? null,
          distanceM: pinState.lastDistanceM,
          fix,
        });
      }
      events.push({ ...base, type: "RED_ALERT", entityIds: open.map((entity) => entity.entityId) });
      clearAlertClocks(pinState);
    }
  }

  finishStopIfDone(state, stop, "COMPLETED", now, events);
}

/* -------------------------------------------------------------------------- */
/* Applying a fix (arrival, dwell start, watermark, alert zones)              */
/* -------------------------------------------------------------------------- */

type FixContext = {
  ping: LocationPing;
  now: TrackerTime;
  config: TrackerConfig;
  stopId: string;
  sharp: boolean;
  /** The MR is within the doorstep radius of some pin of the active stop (working the stop, not loitering). */
  atAnyDoorstep: boolean;
  /** Beyond the leave radius of every located pin: the MR has left the stop altogether. */
  awayFromAll: boolean;
};

function updateWatermark(pinState: PinState, pin: TrackerPin, distance: number, ctx: FixContext, events: TrackerEvent[]): void {
  if (!ctx.sharp) return;
  const { ping, config } = ctx;
  if (distance <= config.doorstepRadiusM) {
    if (!pinState.watermark || ping.accuracyM <= pinState.watermark.accuracyM) {
      pinState.watermark = { lat: ping.lat, lng: ping.lng, accuracyM: ping.accuracyM, capturedAtMs: ping.timestampMs };
    }
  } else if (pinState.watermark && distance > watermarkExpiryM(config, pin.kind)) {
    pinState.watermark = null;
    events.push({ type: "WATERMARK_EXPIRED", atMs: ctx.now.wallMs, stopId: ctx.stopId, pinId: pin.pinId });
  }
}

function updateAlertClocks(pinState: PinState, distance: number, ctx: FixContext): void {
  const { config, now } = ctx;
  if (distance <= config.leaveRadiusM) pinState.engaged = true;

  if (distance <= config.doorstepRadiusM) {
    clearAlertClocks(pinState);
  } else if (distance <= config.leaveRadiusM) {
    pinState.redStartedAt = null;
    if (ctx.atAnyDoorstep || pinState.yellowAlerted) pinState.yellowStartedAt = null;
    else pinState.yellowStartedAt ??= now;
  } else {
    pinState.yellowStartedAt = null;
    // Only a sharp fix proves the MR left; a weak indoor bounce past the leave radius must never start a Red Alert.
    if (ctx.sharp && (pinState.engaged || ctx.awayFromAll)) pinState.redStartedAt ??= now;
  }
}

function applyFix(state: TrackerState, ping: LocationPing, now: TrackerTime, config: TrackerConfig, events: TrackerEvent[]): void {
  state.lastFix = { lat: ping.lat, lng: ping.lng, accuracyM: ping.accuracyM, timestampMs: ping.timestampMs };
  const stop = getActiveStop(state);
  if (!stop) return;
  const distances = new Map(stop.pins.map((pin) => [pin.pinId, distanceToPinM(ping, pin)] as const));
  const locatable = ping.accuracyM <= MAX_COARSE_ACCURACY_M;

  if (stop.status === "PLANNED") {
    if (!locatable) return;
    const radius = arrivalRadiusM(config, state.platform);
    const crossed = stop.pins.find((pin) => {
      const distance = distances.get(pin.pinId);
      return distance != null && distance <= radius;
    });
    if (!crossed) return;
    stop.status = "ARRIVED";
    stop.arrivedAt = now;
    events.push({ type: "ARRIVED", atMs: now.wallMs, stopId: stop.stopId, pinId: crossed.pinId });
  }
  if (stop.status !== "ARRIVED") return;

  const located = [...distances.values()].filter((distance): distance is number => distance !== null);
  const ctx: FixContext = {
    ping,
    now,
    config,
    stopId: stop.stopId,
    sharp: ping.accuracyM <= config.accuracyBarM,
    atAnyDoorstep: located.some((distance) => distance <= config.doorstepRadiusM),
    awayFromAll: located.every((distance) => distance > config.leaveRadiusM),
  };

  for (const pin of stop.pins) {
    const pinState = state.pins[pin.pinId];
    const distance = distances.get(pin.pinId) ?? null;
    if (!pinState || distance === null || unresolvedOnPin(stop, pin.pinId).length === 0) continue;
    pinState.lastDistanceM = distance;
    if (locatable && distance <= config.doorstepRadiusM && !pinState.dwellStartedAt) {
      pinState.dwellStartedAt = now;
      events.push({ type: "DWELL_STARTED", atMs: now.wallMs, stopId: stop.stopId, pinId: pin.pinId });
    }
    updateWatermark(pinState, pin, distance, ctx, events);
    updateAlertClocks(pinState, distance, ctx);
  }
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/** Start Route: builds the stops from today's plan and arms the first unresolved one. */
export function startRoute(routePlan: RoutePlan, nowMs: number, monotonicMs: number, platform: DevicePlatform): TrackerStep {
  const state: TrackerState = {
    version: TRACKER_STATE_VERSION,
    routePlanId: routePlan.id,
    platform,
    status: "TRACKING",
    startedAtMs: nowMs,
    endedAtMs: null,
    clock: createTrackerClock(nowMs, monotonicMs),
    stops: buildTrackerStops(routePlan),
    activeStopId: null,
    pins: {},
    lastFix: null,
  };
  const events: TrackerEvent[] = [];
  armNextStop(state, { elapsedMs: 0, wallMs: nowMs }, events);
  return { nextState: state, events };
}

/**
 * One GPS fix. A mocked or malformed fix is dropped before it can touch any clock. Timers run first against the last
 * known position (that is where the MR was while the time passed), then the new fix is applied.
 */
export function processLocationPing(state: TrackerState, ping: LocationPing, config: TrackerConfig): TrackerStep {
  if (state.status !== "TRACKING" || ping.mocked || !isValidFix(ping)) return unchanged(state);
  const next = clone(state);
  const now = advanceTrackerClock(next.clock, ping);
  const events: TrackerEvent[] = [
    {
      type: "LOCATION_PING",
      atMs: ping.timestampMs,
      routePlanId: next.routePlanId,
      platform: next.platform,
      fix: { lat: ping.lat, lng: ping.lng, accuracyM: ping.accuracyM },
    },
  ];
  runTimers(next, now, config, events);
  applyFix(next, ping, now, config, events);
  return { nextState: next, events };
}

/** Time passing without a fix (GPS dead indoors, heartbeat, UI countdown): only the dwell / yellow / red clocks move. */
export function processClockTick(state: TrackerState, tick: ClockTick, config: TrackerConfig): TrackerStep {
  if (state.status !== "TRACKING" || !isValidTick(tick)) return unchanged(state);
  const next = clone(state);
  const now = advanceTrackerClock(next.clock, tick);
  const events: TrackerEvent[] = [];
  runTimers(next, now, config, events);
  return { nextState: next, events };
}

/** Records a passed submit (after evaluateSniperPing) or a Did Not Meet; cancels that pin's clocks once it is done. */
export function resolveEntity(state: TrackerState, entityId: string, outcome: ResolveOutcome, nowMs: number): TrackerStep {
  if (state.status !== "TRACKING") throw new TrackerInputError("ROUTE_ENDED", "The route has ended.");
  const next = clone(state);
  const stop = getActiveStop(next);
  const entity = stop?.entities.find((candidate) => candidate.entityId === entityId);
  if (!stop || !entity) throw new TrackerInputError("ENTITY_NOT_ACTIVE", "This visit is not part of the active stop.");
  if (entity.outcome !== null) throw new TrackerInputError("ENTITY_ALREADY_RESOLVED", "This visit is already finished.");
  const pinState = next.pins[entity.pinId];
  if (!pinState?.dwellUnlocked) throw new TrackerInputError("DWELL_LOCKED", "Walk to the door to unlock this form.");

  const at = actionTime(next, nowMs);
  entity.outcome = outcome;
  entity.resolvedAtMs = nowMs;
  const events: TrackerEvent[] = [{ type: "ENTITY_RESOLVED", atMs: nowMs, stopId: stop.stopId, entityId, outcome }];
  if (unresolvedOnPin(stop, entity.pinId).length === 0) clearAlertClocks(pinState);
  finishStopIfDone(next, stop, "COMPLETED", at, events);
  return { nextState: next, events };
}

/** Formal skip (before or after arrival): every still-unresolved entity closes as MR_DIVERTED and the next stop arms. */
export function divertActiveStop(state: TrackerState, reason: string, nowMs: number): TrackerStep {
  if (state.status !== "TRACKING") throw new TrackerInputError("ROUTE_ENDED", "The route has ended.");
  const trimmed = reason.trim();
  if (trimmed.length === 0) throw new TrackerInputError("DIVERT_REASON_REQUIRED", "A reason is required to divert this stop.");
  if (trimmed.length > DIVERT_REASON_MAX_LENGTH) {
    throw new TrackerInputError("DIVERT_REASON_TOO_LONG", `Keep the reason under ${DIVERT_REASON_MAX_LENGTH} characters.`);
  }
  const next = clone(state);
  const stop = getActiveStop(next);
  if (!stop) throw new TrackerInputError("NO_ACTIVE_STOP", "There is no active stop to divert.");

  const events: TrackerEvent[] = [];
  for (const entity of unresolvedEntities(stop)) {
    entity.outcome = "MR_DIVERTED";
    entity.resolvedAtMs = nowMs;
    events.push({ type: "MR_DIVERTED", atMs: nowMs, stopId: stop.stopId, entityId: entity.entityId, reason: trimmed });
  }
  finishStopIfDone(next, stop, "MR_DIVERTED", actionTime(next, nowMs), events);
  return { nextState: next, events };
}

/** End Route: cancels every clock and closes all unfinished work as EOD_AUTO_DIVERT. Never raises a Red Alert. */
export function endRoute(state: TrackerState, nowMs: number): TrackerStep {
  if (state.status === "ENDED") return unchanged(state);
  const next = clone(state);
  const events: TrackerEvent[] = [];
  for (const stop of next.stops) {
    const open = unresolvedEntities(stop);
    if (open.length === 0) continue;
    for (const entity of open) {
      entity.outcome = "EOD_AUTO_DIVERT";
      entity.resolvedAtMs = nowMs;
      events.push({ type: "EOD_AUTO_DIVERT", atMs: nowMs, stopId: stop.stopId, entityId: entity.entityId });
    }
    stop.status = "EOD_AUTO_DIVERT";
  }
  next.status = "ENDED";
  next.endedAtMs = nowMs;
  next.activeStopId = null;
  next.pins = {};
  return { nextState: next, events };
}
