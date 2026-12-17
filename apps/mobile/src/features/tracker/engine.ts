import { EOD_NOTE_MAX_LENGTH, EOD_NOTE_MIN_LENGTH, type DevicePlatform } from "@dravya/shared";
import type { RoutePlan } from "../../api/read-models";
import { advanceTrackerClock, createTrackerClock, elapsedBetween, isValidTick } from "./clock";
import { shouldRecordBreadcrumb } from "./breadcrumbs";
import { arrivalRadiusM, MAX_COARSE_ACCURACY_M, watermarkExpiryM, type TrackerConfig } from "./config";
import { distanceToPinM, isValidFix } from "./geo";
import { buildAdHocStop, buildTrackerStops } from "./route-stops";
import { divertedEntities, findSubjectOnRoute, getActiveStop, isSelectableStop, unresolvedEntities, unresolvedOnPin } from "./state-queries";
import {
  TRACKER_STATE_VERSION,
  type AdHocStopInput,
  type AdHocStopOptions,
  type AdHocSubject,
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
  | "DIVERT_REASON_TOO_LONG"
  | "CANNOT_SWITCH_WHILE_ARRIVED"
  | "STOP_NOT_FOUND"
  | "STOP_ALREADY_FINISHED"
  | "INVALID_NEXT_STOP"
  | "AD_HOC_NOT_ACTIVE"
  | "AD_HOC_OUT_OF_AREA"
  | "INVALID_AD_HOC_STOP"
  | "ALREADY_ON_ROUTE"
  | "ALREADY_ON_ROUTE_DIVERTED"
  | "EOD_NOTE_TOO_SHORT"
  | "EOD_NOTE_TOO_LONG";

export const TRACKER_INPUT_MESSAGES = {
  CANNOT_SWITCH_WHILE_ARRIVED: "Finish or divert your current stop before switching to another stop.",
  AD_HOC_NOT_ACTIVE: "Only approved active doctors and chemists can be added to a route.",
  AD_HOC_OUT_OF_AREA: "Only doctors and chemists in your assigned Areas can be added to your route.",
  ALREADY_ON_ROUTE: "This doctor or chemist is already on today's route.",
  ALREADY_ON_ROUTE_DIVERTED: "You diverted this stop earlier today. Tap GO to revisit it.",
  EOD_NOTE_TOO_SHORT: "Please write at least 5 characters about your day for your ASM before ending your route.",
} as const;

export class TrackerInputError extends Error {
  constructor(
    readonly code: TrackerInputErrorCode,
    message: string,
    /** The stop the error points at (ALREADY_ON_ROUTE*: where the doctor / chemist already is, for a 1-tap GO). */
    readonly stopId: string | null = null,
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
  mockedSeen: false,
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

/** MAIN_GATE pin states handed from a closing stop to the next stop on the same gate, keyed by pinId. */
type GateCarry = ReadonlyMap<string, PinState>;
const NO_CARRY: GateCarry = new Map();

const pinsWithOpenWork = (stop: TrackerStop): Set<string> => new Set(unresolvedEntities(stop).map((entity) => entity.pinId));

/**
 * The MAIN_GATE doorstep work of an ARRIVED stop that a later stop on the same gate inherits (Master Guide §6: one
 * dwell unlocks every doctor on the pin, even when the ASM planned them as separate stops or one was added ad-hoc).
 * Only pins in `livePinIds` qualify: a pin whose doctors were all finished earlier is no longer watched (watermark
 * expiry and the red clock stop), so its state is stale. A pin the MR walked away from (red clock running, or
 * LEFT_WITHOUT_SUBMIT) never carries. The yellow / red clocks always start over; mockedSeen is kept.
 */
function gateCarry(state: TrackerState, stop: TrackerStop, livePinIds: ReadonlySet<string>): GateCarry {
  const carry = new Map<string, PinState>();
  if (stop.status !== "ARRIVED") return carry;
  for (const pin of stop.pins) {
    const pinState = state.pins[pin.pinId];
    if (pin.kind !== "MAIN_GATE" || !livePinIds.has(pin.pinId) || !pinState?.dwellStartedAt || pinState.redStartedAt) continue;
    if (stop.entities.some((entity) => entity.pinId === pin.pinId && entity.outcome === "LEFT_WITHOUT_SUBMIT")) continue;
    carry.set(pin.pinId, { ...pinState, yellowStartedAt: null, yellowAlerted: false, redStartedAt: null });
  }
  return carry;
}

/**
 * Makes `stop` the only armed stop (or disarms everything for null): every other pin's doorstep, watermark and alert
 * clocks are dropped, and only the stop's pins that still have unresolved work get fresh ones. A pin found in `carry`
 * keeps its doorstep state instead, and the stop is ARRIVED at once: the MR is already standing at that gate.
 */
function armStop(state: TrackerState, stop: TrackerStop | null, at: TrackerTime, events: TrackerEvent[], carry: GateCarry = NO_CARRY): void {
  state.activeStopId = stop?.stopId ?? null;
  state.pins = {};
  if (!stop) return;
  const carried: string[] = [];
  for (const pin of stop.pins) {
    if (unresolvedOnPin(stop, pin.pinId).length === 0) continue;
    const inherited = carry.get(pin.pinId);
    state.pins[pin.pinId] = inherited ? { ...inherited } : freshPinState();
    if (inherited) carried.push(pin.pinId);
  }
  events.push({ type: "STOP_ARMED", atMs: at.wallMs, stopId: stop.stopId });
  if (carried.length === 0) return;

  stop.status = "ARRIVED";
  stop.arrivedAt = at;
  events.push({ type: "ARRIVED", atMs: at.wallMs, stopId: stop.stopId, pinId: carried[0]! });
  for (const pinId of carried) {
    if (!state.pins[pinId]?.dwellUnlocked) continue;
    const entityIds = unresolvedOnPin(stop, pinId).map((entity) => entity.entityId);
    events.push({ type: "DWELL_UNLOCKED", atMs: at.wallMs, stopId: stop.stopId, pinId, entityIds });
  }
}

/**
 * Arms the first stop (route order) that still has an untouched, unresolved entity, except that a stop on a gate the
 * MR is still standing at (`carry`) goes first. MR_DIVERTED stops are never re-armed automatically: only GO reopens
 * them. None left disarms every geofence while the route stays open.
 */
function armNextStop(state: TrackerState, at: TrackerTime, events: TrackerEvent[], carry: GateCarry = NO_CARRY): void {
  const open = state.stops.filter((stop) => unresolvedEntities(stop).length > 0);
  const sameGate = carry.size === 0 ? undefined : open.find((stop) => [...pinsWithOpenWork(stop)].some((pinId) => carry.has(pinId)));
  armStop(state, sameGate ?? open[0] ?? null, at, events, carry);
}

/** GO on a diverted stop: only its MR_DIVERTED entities become unresolved again; finished ones keep their outcome. */
function reopenDiverted(stop: TrackerStop, at: TrackerTime, events: TrackerEvent[]): void {
  const reopened = divertedEntities(stop);
  if (reopened.length === 0) return;
  for (const entity of reopened) {
    entity.outcome = null;
    entity.resolvedAtMs = null;
    entity.reopenedFrom = "MR_DIVERTED";
  }
  stop.status = "PLANNED";
  stop.arrivedAt = null;
  events.push({ type: "STOP_REOPENED", atMs: at.wallMs, stopId: stop.stopId, entityIds: reopened.map((entity) => entity.entityId) });
}

/** The stop GO / divert may switch to: it exists, is not the current one, and still has open or revisitable work. */
function switchTarget(state: TrackerState, stopId: string, invalidCode: "STOP_NOT_FOUND" | "INVALID_NEXT_STOP"): TrackerStop {
  const target = state.stops.find((stop) => stop.stopId === stopId);
  if (!target) throw new TrackerInputError(invalidCode, "This stop is not on today's route.");
  if (!isSelectableStop(target)) throw new TrackerInputError("STOP_ALREADY_FINISHED", "Every visit on this stop is already finished.", stopId);
  return target;
}

function finishStopIfDone(
  state: TrackerState,
  stop: TrackerStop,
  closedAs: StopStatus,
  at: TrackerTime,
  events: TrackerEvent[],
  carry: GateCarry = NO_CARRY,
): void {
  if (unresolvedEntities(stop).length > 0) return;
  stop.status = closedAs;
  armNextStop(state, at, events, carry);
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
    lastBreadcrumb: null,
    eodNote: null,
  };
  const events: TrackerEvent[] = [];
  armNextStop(state, { elapsedMs: 0, wallMs: nowMs }, events);
  return { nextState: state, events };
}

/**
 * One GPS fix. A mocked or malformed fix never unlocks, watermarks, or moves alert clocks. A mocked-but-valid fix only
 * sets `mockedSeen` on active pins so VISIT_SUBMISSION can flag gpsMocked silently. Timers run first against the last
 * known position (that is where the MR was while the time passed), then the new fix is applied. Every fix drives the
 * engine, but LOCATION_PING is emitted only when shouldRecordBreadcrumb accepts it.
 */
export function processLocationPing(state: TrackerState, ping: LocationPing, config: TrackerConfig): TrackerStep {
  if (state.status !== "TRACKING" || !isValidFix(ping)) return unchanged(state);
  if (ping.mocked) {
    const next = clone(state);
    let changed = false;
    for (const pinState of Object.values(next.pins)) {
      if (!pinState.mockedSeen) {
        pinState.mockedSeen = true;
        changed = true;
      }
    }
    return changed ? { nextState: next, events: [] } : unchanged(state);
  }
  const next = clone(state);
  const now = advanceTrackerClock(next.clock, ping);
  const events: TrackerEvent[] = [];
  if (shouldRecordBreadcrumb(next.lastBreadcrumb, ping)) {
    next.lastBreadcrumb = { lat: ping.lat, lng: ping.lng, accuracyM: ping.accuracyM, timestampMs: ping.timestampMs };
    events.push({
      type: "LOCATION_PING",
      atMs: ping.timestampMs,
      routePlanId: next.routePlanId,
      platform: next.platform,
      fix: { lat: ping.lat, lng: ping.lng, accuracyM: ping.accuracyM },
    });
  }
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
  const carry = gateCarry(next, stop, pinsWithOpenWork(stop));
  entity.outcome = outcome;
  entity.resolvedAtMs = nowMs;
  const events: TrackerEvent[] = [{ type: "ENTITY_RESOLVED", atMs: nowMs, stopId: stop.stopId, entityId, outcome }];
  if (unresolvedOnPin(stop, entity.pinId).length === 0) clearAlertClocks(pinState);
  finishStopIfDone(next, stop, "COMPLETED", at, events, carry);
  return { nextState: next, events };
}

/**
 * GO: arms `stopId` instead of the current stop. Refused while the MR stands ARRIVED at a stop with unfinished work
 * (finish or divert it first). A previously diverted stop has only its MR_DIVERTED entities reopened, and comes back
 * PLANNED with fresh pin clocks so arrival and the 60 s doorstep dwell start over.
 */
export function selectActiveStop(state: TrackerState, stopId: string, nowMs: number, monotonicMs: number): TrackerStep {
  if (state.status !== "TRACKING") throw new TrackerInputError("ROUTE_ENDED", "The route has ended.");
  if (state.activeStopId === stopId) return unchanged(state);
  const current = getActiveStop(state);
  if (current?.status === "ARRIVED" && unresolvedEntities(current).length > 0) {
    throw new TrackerInputError("CANNOT_SWITCH_WHILE_ARRIVED", TRACKER_INPUT_MESSAGES.CANNOT_SWITCH_WHILE_ARRIVED, current.stopId);
  }
  const next = clone(state);
  const target = switchTarget(next, stopId, "STOP_NOT_FOUND");
  const tick = { timestampMs: nowMs, monotonicMs };
  const at = isValidTick(tick) ? advanceTrackerClock(next.clock, tick) : actionTime(next, nowMs);
  const events: TrackerEvent[] = [];
  reopenDiverted(target, at, events);
  armStop(next, target, at, events);
  return { nextState: next, events };
}

/**
 * Formal skip (before or after arrival): every still-unresolved entity on the active stop closes as MR_DIVERTED and
 * its clocks are cancelled. `nextStopId` (any other stop with open or diverted work) is armed next; otherwise the
 * first untouched stop in route order. With none left nothing is armed, but the route stays open for GO, an ad-hoc
 * stop or End Route.
 */
export function divertActiveStop(state: TrackerState, reason: string, nowMs: number, nextStopId?: string): TrackerStep {
  if (state.status !== "TRACKING") throw new TrackerInputError("ROUTE_ENDED", "The route has ended.");
  const trimmed = reason.trim();
  if (trimmed.length === 0) throw new TrackerInputError("DIVERT_REASON_REQUIRED", "A reason is required to divert this stop.");
  if (trimmed.length > DIVERT_REASON_MAX_LENGTH) {
    throw new TrackerInputError("DIVERT_REASON_TOO_LONG", `Keep the reason under ${DIVERT_REASON_MAX_LENGTH} characters.`);
  }
  const next = clone(state);
  const stop = getActiveStop(next);
  if (!stop) throw new TrackerInputError("NO_ACTIVE_STOP", "There is no active stop to divert.");
  if (nextStopId === stop.stopId) throw new TrackerInputError("INVALID_NEXT_STOP", "Pick a different stop to go to next.", nextStopId);
  const chosen = nextStopId === undefined ? null : switchTarget(next, nextStopId, "INVALID_NEXT_STOP");

  const at = actionTime(next, nowMs);
  const carry = gateCarry(next, stop, pinsWithOpenWork(stop));
  const events: TrackerEvent[] = [];
  for (const entity of unresolvedEntities(stop)) {
    entity.outcome = "MR_DIVERTED";
    entity.resolvedAtMs = nowMs;
    if (entity.reopenedFrom === null) {
      events.push({ type: "MR_DIVERTED", atMs: nowMs, stopId: stop.stopId, entityId: entity.entityId, reason: trimmed });
    }
    entity.reopenedFrom = null;
  }
  stop.status = "MR_DIVERTED";
  if (chosen) {
    reopenDiverted(chosen, at, events);
    armStop(next, chosen, at, events, carry);
  } else {
    armNextStop(next, at, events, carry);
  }
  return { nextState: next, events };
}

function checkAdHocSubject(state: TrackerState, subject: AdHocSubject, areaIds: readonly string[]): void {
  if (subject.status !== "ACTIVE") throw new TrackerInputError("AD_HOC_NOT_ACTIVE", TRACKER_INPUT_MESSAGES.AD_HOC_NOT_ACTIVE);
  if (subject.areaId === null || !areaIds.includes(subject.areaId)) {
    throw new TrackerInputError("AD_HOC_OUT_OF_AREA", TRACKER_INPUT_MESSAGES.AD_HOC_OUT_OF_AREA);
  }
  const existing = findSubjectOnRoute(state, subject.entityId);
  if (!existing) return;
  if (existing.entity.outcome === "MR_DIVERTED") {
    throw new TrackerInputError("ALREADY_ON_ROUTE_DIVERTED", TRACKER_INPUT_MESSAGES.ALREADY_ON_ROUTE_DIVERTED, existing.stop.stopId);
  }
  throw new TrackerInputError("ALREADY_ON_ROUTE", TRACKER_INPUT_MESSAGES.ALREADY_ON_ROUTE, existing.stop.stopId);
}

/**
 * Appends an ad-hoc stop (an ACTIVE doctor / chemist of the MR's assigned Areas that is not on today's route yet) and
 * queues AD_HOC_STOP_ADDED. It is armed at once only when nothing is armed, or with `activateNow` while the current
 * stop is still PLANNED (en route): the ARRIVED doorstep lock is never broken.
 */
export function addAdHocStop(state: TrackerState, input: AdHocStopInput, nowMs: number, options: AdHocStopOptions = {}): TrackerStep {
  if (state.status !== "TRACKING") throw new TrackerInputError("ROUTE_ENDED", "The route has ended.");
  const linked = input.linkedChemist ?? null;
  if (linked && (input.entity.entityType !== "DOCTOR" || linked.entity.entityType !== "CHEMIST")) {
    throw new TrackerInputError("INVALID_AD_HOC_STOP", "A linked chemist can only be added together with its doctor.");
  }
  const members = [
    { targetId: input.targetId, entity: input.entity, isLinkedChemist: false },
    ...(linked ? [{ targetId: linked.targetId, entity: linked.entity, isLinkedChemist: true }] : []),
  ];
  for (const member of members) checkAdHocSubject(state, member.entity, input.areaIds);

  const next = clone(state);
  const stop = buildAdHocStop(input, next.stops);
  next.stops.push(stop);
  const at = actionTime(next, nowMs);
  const events: TrackerEvent[] = [
    {
      type: "AD_HOC_STOP_ADDED",
      atMs: nowMs,
      routePlanId: next.routePlanId,
      stopId: stop.stopId,
      targets: members.map((member) => ({
        targetId: member.targetId,
        targetType: member.entity.entityType,
        subjectId: member.entity.entityId,
        isLinkedChemist: member.isLinkedChemist,
      })),
    },
  ];
  const current = getActiveStop(next);
  if (!current || (options.activateNow === true && current.status === "PLANNED")) armStop(next, stop, at, events);
  return { nextState: next, events };
}

/**
 * End Route: requires the MR's day note (>= 5 characters after trimming) for the ASM, cancels every clock, closes
 * untouched work as EOD_AUTO_DIVERT and queues ROUTE_ENDED last. MR_DIVERTED stays MR_DIVERTED (a reopened but
 * unworked one goes back to it). Never raises a Red Alert.
 */
export function endRoute(state: TrackerState, nowMs: number, eodNote: string): TrackerStep {
  if (state.status === "ENDED") return unchanged(state);
  const note = eodNote.trim();
  if (note.length < EOD_NOTE_MIN_LENGTH) throw new TrackerInputError("EOD_NOTE_TOO_SHORT", TRACKER_INPUT_MESSAGES.EOD_NOTE_TOO_SHORT);
  if (note.length > EOD_NOTE_MAX_LENGTH) {
    throw new TrackerInputError("EOD_NOTE_TOO_LONG", `Keep your day note under ${EOD_NOTE_MAX_LENGTH} characters.`);
  }
  return closeRoute(state, nowMs, note);
}

/**
 * A different plan was started on this phone while an older route was still open: closes it locally exactly like End
 * Route but queues no ROUTE_ENDED (there is no MR note); the server's 11:30 PM IST job ends it with eod_note = NULL.
 */
export function abandonRoute(state: TrackerState, nowMs: number): TrackerStep {
  return state.status === "ENDED" ? unchanged(state) : closeRoute(state, nowMs, null);
}

function closeRoute(state: TrackerState, nowMs: number, note: string | null): TrackerStep {
  const next = clone(state);
  const events: TrackerEvent[] = [];
  for (const stop of next.stops) {
    const open = unresolvedEntities(stop);
    if (open.length === 0) continue;
    let closedAtEod = false;
    for (const entity of open) {
      entity.resolvedAtMs = nowMs;
      if (entity.reopenedFrom === "MR_DIVERTED") {
        entity.outcome = "MR_DIVERTED";
        entity.reopenedFrom = null;
        continue;
      }
      entity.outcome = "EOD_AUTO_DIVERT";
      closedAtEod = true;
      events.push({ type: "EOD_AUTO_DIVERT", atMs: nowMs, stopId: stop.stopId, entityId: entity.entityId });
    }
    stop.status = closedAtEod ? "EOD_AUTO_DIVERT" : "MR_DIVERTED";
  }
  next.status = "ENDED";
  next.endedAtMs = nowMs;
  next.activeStopId = null;
  next.pins = {};
  next.eodNote = note;
  if (note !== null) events.push({ type: "ROUTE_ENDED", atMs: nowMs, routePlanId: next.routePlanId, eodNote: note });
  return { nextState: next, events };
}
