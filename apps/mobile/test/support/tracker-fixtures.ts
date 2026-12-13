import type { DevicePlatform } from "@dravya/shared";
import type { RoutePlan } from "../../src/api/read-models";
import { DEFAULT_TRACKER_CONFIG, type TrackerConfig } from "../../src/features/tracker/config";
import {
  addAdHocStop,
  divertActiveStop,
  endRoute,
  evaluateSniperPing,
  processClockTick,
  processLocationPing,
  resolveEntity,
  selectActiveStop,
  startRoute,
} from "../../src/features/tracker/engine";
import type {
  AdHocStopInput,
  AdHocStopOptions,
  AdHocSubject,
  LatLng,
  LocationPing,
  ResolveOutcome,
  TrackerEvent,
  TrackerState,
  TrackerStep,
} from "../../src/features/tracker/types";
import { target, uuid } from "./home-fixtures";

/** A valid End Route note for the ASM (>= 5 characters after trimming). */
export const DAY_NOTE = "Covered Andheri West; Dr. Iyer asked for samples.";
export const AREA_ID = "00000000-0000-4000-8000-0000000a0001";
export const OTHER_AREA_ID = "00000000-0000-4000-8000-0000000a0002";

/** An ACTIVE doctor / chemist from the offline directory cache, in the MR's Area unless overridden. */
export function adHocSubject(point: LatLng, overrides: Partial<AdHocSubject> = {}): AdHocSubject {
  return {
    entityId: uuid(),
    entityType: "DOCTOR",
    name: "Dr. Walk-in",
    facilityName: "Walk-in Clinic",
    lat: point.lat,
    lng: point.lng,
    pinType: overrides.entityType === "CHEMIST" ? "CHEMIST" : "FRONT_DOOR",
    status: "ACTIVE",
    areaId: AREA_ID,
    ...overrides,
  };
}

export function adHocInput(entity: AdHocSubject, extra: Partial<AdHocStopInput> = {}): AdHocStopInput {
  return { stopId: uuid(), targetId: uuid(), entity, linkedChemist: null, areaIds: [AREA_ID], ...extra };
}

/** Same mean Earth radius as geoDistanceMeters, so a pure north offset of N metres measures exactly N metres. */
const METERS_PER_DEGREE = (6_371_008.8 * Math.PI) / 180;
export const BASE: LatLng = { lat: 19.1, lng: 72.85 };
export const north = (meters: number, from: LatLng = BASE): LatLng => ({ lat: from.lat + meters / METERS_PER_DEGREE, lng: from.lng });

export const T0 = Date.parse("2026-12-14T04:00:00.000Z");
export const MONO0 = 5_000_000;

export const doctorAt = (point: LatLng, facility: "FRONT_DOOR" | "MAIN_GATE" = "FRONT_DOOR", name = "Dr. Mehta") =>
  target({ kind: "DOCTOR", facility_type: facility, latitude: point.lat, longitude: point.lng, name });
export const chemistAt = (point: LatLng, name = "Apollo Pharmacy") =>
  target({ kind: "CHEMIST", is_linked_chemist: true, latitude: point.lat, longitude: point.lng, name });

type PingOptions = { accuracyM?: number; mocked?: boolean; wallSkewMs?: number };

/** Drives the pure engine with a simulated monotonic + wall clock and records every emitted event. */
export function createTrackerSim(plan: RoutePlan, options: { platform?: DevicePlatform; config?: TrackerConfig } = {}) {
  const config = options.config ?? DEFAULT_TRACKER_CONFIG;
  let mono = MONO0;
  let wall = T0;
  const started = startRoute(plan, wall, mono, options.platform ?? "ANDROID");
  let state = started.nextState;
  const events: TrackerEvent[] = [...started.events];

  const apply = (step: TrackerStep) => {
    state = step.nextState;
    events.push(...step.events);
    return step.events;
  };
  const fix = (point: LatLng, opts: PingOptions = {}): LocationPing => ({
    lat: point.lat,
    lng: point.lng,
    accuracyM: opts.accuracyM ?? 8,
    mocked: opts.mocked ?? false,
    timestampMs: wall + (opts.wallSkewMs ?? 0),
    monotonicMs: mono,
  });

  return {
    config,
    events,
    get state(): TrackerState {
      return state;
    },
    set state(next: TrackerState) {
      state = next;
    },
    get wallMs() {
      return wall;
    },
    /** Moves both clocks forward together (real time passing). */
    advance(seconds: number) {
      mono += seconds * 1000;
      wall += seconds * 1000;
    },
    /** Moves only the clocks the test names: a phone clock edit, or a reboot that restarts the monotonic source. */
    setClocks(next: { wallMs?: number; monotonicMs?: number }) {
      if (next.wallMs !== undefined) wall = next.wallMs;
      if (next.monotonicMs !== undefined) mono = next.monotonicMs;
    },
    fix,
    ping: (point: LatLng, opts?: PingOptions) => apply(processLocationPing(state, fix(point, opts), config)),
    tick: () => apply(processClockTick(state, { timestampMs: wall, monotonicMs: mono }, config)),
    resolve: (entityId: string, outcome: ResolveOutcome) => apply(resolveEntity(state, entityId, outcome, wall)),
    divert: (reason: string, nextStopId?: string) => apply(divertActiveStop(state, reason, wall, nextStopId)),
    go: (stopId: string) => apply(selectActiveStop(state, stopId, wall, mono)),
    addAdHoc: (input: AdHocStopInput, options?: AdHocStopOptions) => apply(addAdHocStop(state, input, wall, options)),
    end: (note = DAY_NOTE) => apply(endRoute(state, wall, note)),
    sniper: (pinId: string, point: LatLng | null, opts?: PingOptions) => evaluateSniperPing(state, pinId, point ? fix(point, opts) : null, config),
    pinIdOf: (entityId: string) => {
      for (const stop of state.stops) {
        const entity = stop.entities.find((candidate) => candidate.entityId === entityId);
        if (entity) return entity.pinId;
      }
      throw new Error(`unknown entity ${entityId}`);
    },
    outcomeOf: (entityId: string) => {
      for (const stop of state.stops) {
        const entity = stop.entities.find((candidate) => candidate.entityId === entityId);
        if (entity) return entity.outcome;
      }
      throw new Error(`unknown entity ${entityId}`);
    },
  };
}

export const typesOf = (events: readonly TrackerEvent[]) => events.map((event) => event.type);
export const ofType = <T extends TrackerEvent["type"]>(events: readonly TrackerEvent[], type: T) =>
  events.filter((event): event is Extract<TrackerEvent, { type: T }> => event.type === type);
