import { isPastIstRouteDate, type DevicePlatform } from "@dravya/shared";
import type { RoutePlan } from "../../api/read-models";
import { loadMorningPrefetch } from "../../storage/home-cache";
import { releaseRouteBackoff, type NewOutboxItem, type OutboxClock } from "../../storage/outbox";
import type { SqlDatabase } from "../../storage/sql";
import { clearTrackerState, commitTrackerStep, loadTrackerConfig, loadTrackerState, type TrackerCommitEffect } from "../../storage/tracker-state";
import { ensureRouteStartQueued } from "../../sync/route-start-recovery";
import { getCurrentIstDateString } from "../../utils/ist-date";
import {
  isLocationReady,
  type BackgroundTaskAdapter,
  type DeviceClock,
  type DeviceTelemetryAdapter,
  type GeofenceRegion,
  type LocationHardwareAdapter,
  type LocationPermissionStatus,
} from "./adapters";
import { arrivalRadiusM, DEFAULT_TRACKER_CONFIG, type TrackerConfig } from "./config";
import * as engine from "./engine";
import { isValidFix } from "./geo";
import { loadCachedRoutePhase, routeCutoffMs, sessionSurvivesCutoff } from "./route-lifecycle";
import { heartbeatToOutboxItem, routeStartToOutboxItem } from "./outbox-mappers";
import { getActiveStop } from "./state-queries";
import type {
  AdHocStopInput,
  AdHocStopOptions,
  AdHocSubject,
  ClockTick,
  LocationPing,
  ResolveOutcome,
  TrackerEvent,
  TrackerEventType,
  TrackerState,
  TrackerStep,
} from "./types";

export const LOCATION_REQUIRED_MESSAGE = "Location access is strictly required for field duty. Please enable it in Settings to continue.";
export const ROUTE_ALREADY_ENDED_MESSAGE = "Today's route has already ended.";
export { routeCutoffMs };

/** Android's WorkManager safety net runs at the platform minimum; iPhone uses heartbeat_ios_min. */
const ANDROID_SAFETY_NET_MIN = 15;
const GEOFENCE_FIX_TIMEOUT_MS = 10_000;

/** Events that should reach the ASM promptly rather than wait for the next periodic flush (End Route always flushes). */
const FLUSH_ON: ReadonlySet<TrackerEventType> = new Set(["YELLOW_ALERT", "LEFT_WITHOUT_SUBMIT", "ENTITY_RESOLVED", "MR_DIVERTED", "AD_HOC_STOP_ADDED"]);

const DENIED: LocationPermissionStatus = { servicesEnabled: false, foreground: false, background: false };

export type TrackerBlocked =
  | { ok: false; code: "LOCATION_REQUIRED"; message: string }
  | { ok: false; code: "ROUTE_ALREADY_ENDED"; message: string };
export type StartRouteResult = { ok: true; resumed: boolean } | TrackerBlocked;
/** ENDED: this call closed the route. ALREADY_ENDED: it was already closed, so the map must leave. */
export type EndRouteResult = { outcome: "ENDED" | "ALREADY_ENDED" };
export type RestoreResult = { status: "NO_ROUTE" } | { status: "RESTORED" } | { status: "BLOCKED"; message: string };
/** `flush` settles when the triggered outbox flush finishes (null when offline), so a background task can await it. */
export type HeartbeatResult = { status: "NO_ROUTE" | "SENT" | "NO_FIX"; flush: Promise<void> | null };
export type AdHocStopRequest = { entity: AdHocSubject; linkedChemist?: AdHocSubject | null; areaIds: readonly string[] };
/** `armed`: the new stop is the active stop now (nothing was armed, or activateNow while en route). */
export type AdHocStopAdded = { stopId: string; armed: boolean };

export type TrackerSnapshot = {
  state: TrackerState | null;
  config: TrackerConfig;
  /** Pin ids whose arrival circles are armed right now. */
  armedPinIds: readonly string[];
  /** Events produced by the latest transition (arrival, dwell unlock, alerts) for the UI to react to. */
  lastEvents: readonly TrackerEvent[];
  /**
   * False only until this process publishes its first load or mutation.
   * A null state after that means there is no route — it is not "still loading".
   */
  hydrated: boolean;
};

export type TrackerTimers = {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
};

export type TrackerRuntimeDeps = {
  platform: DevicePlatform;
  getDb: () => Promise<SqlDatabase>;
  /** The signed-in user (in a headless wake-up, the owner of the encrypted database); null = nobody to track. */
  getUserId: () => Promise<string | null>;
  location: LocationHardwareAdapter;
  telemetry: DeviceTelemetryAdapter;
  backgroundTask: BackgroundTaskAdapter;
  clock: DeviceClock;
  outboxClock: OutboxClock;
  flushOutbox: () => Promise<unknown>;
  /** Refreshes the cached system_settings; best effort, never awaited by a user action. */
  syncConfig?: (db: SqlDatabase) => Promise<unknown>;
  timers?: TrackerTimers;
};

type Context = { db: SqlDatabase; userId: string; state: TrackerState | null; config: TrackerConfig };
type OpenContext = Context & { state: TrackerState };

const defaultTimers: TrackerTimers = {
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

const chain = (first: TrackerStep, second: TrackerStep): TrackerStep => ({
  nextState: second.nextState,
  events: [...first.events, ...second.events],
});

const withoutClock = (state: TrackerState): string => JSON.stringify({ ...state, clock: null });

/** True when a step changed more than the clock's own bookkeeping (elapsed time and its last readings). */
const changedBeyondClock = (before: TrackerState, after: TrackerState): boolean =>
  before !== after && withoutClock(before) !== withoutClock(after);

const routeTargetIds = (state: TrackerState): Set<string> =>
  new Set(state.stops.flatMap((stop) => stop.entities.map((entity) => entity.entityId)));

async function settle<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await work();
  } catch {
    return fallback;
  }
}

/**
 * The single owner of the live route on the device. Every state mutation (foreground action, background ping,
 * geofence wake-up, heartbeat) runs through one sequential queue, reloads the route from SQLite, applies one Pass 1
 * engine step, commits it atomically with its outbox rows, then re-syncs the hardware: only the active stop's
 * pin(s) stay armed, continuous tracking and the heartbeat run exactly while a route is open.
 */
export class TrackerRuntime {
  private readonly deps: TrackerRuntimeDeps;
  private readonly timers: TrackerTimers;
  private queue: Promise<unknown> = Promise.resolve();
  /** JSON of the armed regions; undefined until this process has armed them (a fresh wake-up re-arms once). */
  private armedKey: string | undefined = undefined;
  private armedPinIds: readonly string[] = [];
  private heartbeatTimer: unknown = null;
  private heartbeatIntervalMs = 0;
  private snapshot: TrackerSnapshot = { state: null, config: { ...DEFAULT_TRACKER_CONFIG }, armedPinIds: [], lastEvents: [], hydrated: false };
  private readonly listeners = new Set<() => void>();

  constructor(deps: TrackerRuntimeDeps) {
    this.deps = deps;
    this.timers = deps.timers ?? defaultTimers;
  }

  get location(): LocationHardwareAdapter {
    return this.deps.location;
  }

  getSnapshot = (): TrackerSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** A consistent read of the persisted route, ordered after every mutation queued before it. */
  readTracking(): Promise<{ state: TrackerState | null; config: TrackerConfig }> {
    return this.enqueue(async () => {
      const ctx = await this.load();
      return { state: ctx?.state ?? null, config: ctx?.config ?? this.snapshot.config };
    });
  }

  /* ------------------------------------------------------------------------ */
  /* User actions                                                             */
  /* ------------------------------------------------------------------------ */

  /**
   * Start or resume today's route. A bundle (or local session) that is already ended never opens the map.
   * An in-progress bundle resumes the same session, including after 23:30 IST when the server has not closed it.
   * A plan from an earlier IST day is already over and never opens the map.
   * The returned promise settles only after that session is published, so the map is not opened on an empty snapshot.
   */
  startRoute(plan: RoutePlan): Promise<StartRouteResult> {
    return this.enqueue(async () => {
      const ctx = await this.load();
      if (!ctx) throw new engine.TrackerInputError("ROUTE_ENDED", "Sign in to start the route.");
      const now = this.deps.clock.now();
      const todayIst = getCurrentIstDateString(new Date(now.timestampMs));
      const todayBundle = await loadMorningPrefetch(ctx.db, ctx.userId, todayIst);
      const bundledToday = todayBundle?.payload.route_plans.some((item) => item.id === plan.id) ?? false;
      if (!bundledToday && isPastIstRouteDate(plan.plan_date, todayIst)) {
        const sessionDate = ctx.state ? getCurrentIstDateString(new Date(ctx.state.startedAtMs)) : null;
        const staleSession =
          ctx.state?.status === "TRACKING" && sessionDate !== null && isPastIstRouteDate(sessionDate, todayIst);
        const staleBundle = await loadMorningPrefetch(ctx.db, ctx.userId, plan.plan_date);
        const cachedStale = staleBundle?.payload.route_plans.some((item) => item.id === plan.id) ?? false;
        // Today's bundle (this plan isn't on it) or yesterday's cached copy both mean the calendar day has moved on.
        if (staleSession || cachedStale || todayBundle !== null) {
          if (staleSession) {
            await clearTrackerState(ctx.db, ctx.userId);
            ctx.state = null;
            await this.stopHardware();
            this.publish(null, ctx.config, this.snapshot.lastEvents);
          }
          return { ok: false, code: "ROUTE_ALREADY_ENDED", message: ROUTE_ALREADY_ENDED_MESSAGE };
        }
      }
      const phase = await loadCachedRoutePhase(ctx.db, ctx.userId, plan.id, new Date(now.timestampMs));
      const serverEnded = Boolean(plan.route_ended_at) || phase === "ENDED";
      const localEnded = ctx.state?.routePlanId === plan.id && ctx.state.status === "ENDED";
      if (serverEnded || localEnded) {
        if (ctx.state?.status === "TRACKING" && ctx.state.routePlanId === plan.id) {
          // The server already closed the day. Keep the local row ENDED so Home and the map agree,
          // without queueing a second set of diverts for stops the cron already closed.
          const closed = engine.abandonRoute(ctx.state, now.timestampMs);
          await this.commit(ctx, { nextState: closed.nextState, events: [] });
        }
        if (ctx.state?.status !== "TRACKING" || ctx.state.routePlanId === plan.id) {
          await this.stopHardware();
          this.publish(ctx.state, ctx.config, this.snapshot.lastEvents);
        }
        return { ok: false, code: "ROUTE_ALREADY_ENDED", message: ROUTE_ALREADY_ENDED_MESSAGE };
      }

      const permissions = await settle(() => this.deps.location.requestPermissions(), DENIED);
      if (!isLocationReady(permissions)) return { ok: false, code: "LOCATION_REQUIRED", message: LOCATION_REQUIRED_MESSAGE };

      const open = ctx.state?.status === "TRACKING" ? ctx.state : null;
      const resumed =
        open !== null &&
        open.routePlanId === plan.id &&
        sessionSurvivesCutoff({
          phase,
          startedAtMs: open.startedAtMs,
          nowMs: now.timestampMs,
          planMarkedStarted: Boolean(plan.route_started_at),
        });
      if (open && !resumed) {
        if (now.timestampMs >= routeCutoffMs(open.startedAtMs)) {
          await clearTrackerState(ctx.db, ctx.userId);
          ctx.state = null;
          this.publish(null, ctx.config, []);
        } else {
          await this.commit(ctx, engine.abandonRoute(open, now.timestampMs));
        }
      }

      await this.startHardware(ctx.config);
      const fix = await settle(() => this.deps.location.getLowPowerFix(), null);
      if (resumed && open) {
        // A resumed route already queued its start. This only fills one in if that row never landed.
        await ensureRouteStartQueued(
          ctx.db,
          { routePlanId: plan.id, startedAtMs: open.startedAtMs, platform: this.deps.platform, fix },
          this.deps.outboxClock,
          false,
        );
        await this.afterTransition(ctx, [], true);
      } else {
        const startedAtMs = now.timestampMs;
        await this.commit(
          ctx,
          engine.startRoute(plan, startedAtMs, now.monotonicMs, this.deps.platform),
          [routeStartToOutboxItem({ routePlanId: plan.id, startedAtMs, platform: this.deps.platform, fix })],
          true,
        );
      }
      this.refreshConfigInBackground(ctx.db);
      await this.flushIfOnline();
      return { ok: true, resumed };
    });
  }

  /**
   * A passed submit (after the Sniper Ping) or a Did Not Meet. `extraItems` (the visit submission) and `effect`
   * (draft delete, local doctor stage, launch-survey completion) commit in the same SQLite transaction.
   */
  submitEntityResolution(
    entityId: string,
    outcome: ResolveOutcome,
    extraItems: readonly NewOutboxItem[] = [],
    effect?: TrackerCommitEffect,
  ): Promise<void> {
    return this.userAction((state, now) => engine.resolveEntity(state, entityId, outcome, now.timestampMs), extraItems, effect);
  }

  /** GO: arms `stopId` (reopening its MR_DIVERTED entities) and re-arms the geofences to exactly that stop's pins. */
  selectActiveStop(stopId: string): Promise<void> {
    return this.userAction((state, now) => engine.selectActiveStop(state, stopId, now.timestampMs, now.monotonicMs));
  }

  /** Diverts the active stop, then arms `nextStopId` (or the next untouched stop); with none left every geofence is disarmed. */
  divertStop(reason: string, nextStopId?: string): Promise<void> {
    return this.userAction((state, now) => engine.divertActiveStop(state, reason, now.timestampMs, nextStopId));
  }

  /** Appends an ad-hoc stop with device-generated ids, committed together with its AD_HOC_STOP_ADDED item. */
  addAdHocStop(request: AdHocStopRequest, options: AdHocStopOptions = {}): Promise<AdHocStopAdded> {
    const newId = () => this.deps.outboxClock.newUuid();
    const input: AdHocStopInput = {
      stopId: newId(),
      targetId: newId(),
      entity: request.entity,
      linkedChemist: request.linkedChemist ? { targetId: newId(), entity: request.linkedChemist } : null,
      areaIds: request.areaIds,
    };
    return this.userAction((state, now) => engine.addAdHocStop(state, input, now.timestampMs, options)).then(() => ({
      stopId: input.stopId,
      armed: this.snapshot.state?.activeStopId === input.stopId,
    }));
  }

  /**
   * End Route with the MR's day note: a note under 5 characters is refused before anything stops. Then unfinished
   * work closes as EOD_AUTO_DIVERT (never a Red Alert), ROUTE_ENDED is queued, every sensor stops and the outbox flushes.
   * A route that is already ended (or has no local session) resolves as ALREADY_ENDED and publishes that fact,
   * so the map can leave instead of treating a stale in-memory session as still live.
   */
  endRoute(eodNote: string): Promise<EndRouteResult> {
    return this.enqueue(async () => {
      const ctx = await this.load();
      if (ctx?.state?.status !== "TRACKING") {
        await this.stopHardware();
        this.publish(ctx?.state ?? null, ctx?.config ?? this.snapshot.config, []);
        return { outcome: "ALREADY_ENDED" };
      }
      const ended = ctx.state;
      const step = engine.endRoute(ended, this.deps.clock.now().timestampMs, eodNote);
      await this.commit(ctx, step);
      await this.stopHardware();
      this.publish(ctx.state, ctx.config, this.snapshot.lastEvents);
      // A visit backing off after a failed send must reach the server before ROUTE_ENDED auto-diverts its stop.
      await settle(() => releaseRouteBackoff(ctx.db, ended.routePlanId, routeTargetIds(ended)), undefined);
      await this.flushIfOnline();
      return { outcome: "ENDED" };
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Sensor inputs                                                            */
  /* ------------------------------------------------------------------------ */

  handleLocationPing(ping: LocationPing): Promise<void> {
    return this.handleLocationPings([ping]);
  }

  /** One delivery from the 20m location task (Android / iOS may batch several fixes); committed as one step. */
  handleLocationPings(pings: readonly LocationPing[]): Promise<void> {
    return this.enqueue(async () => {
      const ctx = await this.openRoute();
      if (!ctx) return;
      let step: TrackerStep = { nextState: ctx.state, events: [] };
      for (const ping of [...pings].sort((a, b) => a.timestampMs - b.timestampMs)) {
        step = chain(step, engine.processLocationPing(step.nextState, ping, ctx.config));
      }
      // Mocked fixes set pin.mockedSeen with no outbox events; still persist so VISIT_SUBMISSION can flag gpsMocked.
      if (step.events.length > 0 || step.nextState !== ctx.state) await this.commit(ctx, step);
    });
  }

  /**
   * Time passing with no fix (dead indoor GPS, the Modal Hub's 1-second tick): only the dwell / yellow / red clocks
   * move. A tick where nothing came due writes nothing and publishes nothing; the next step re-derives the elapsed time
   * from the last committed clock reading.
   */
  handleClockTick(): Promise<void> {
    return this.enqueue(async () => {
      const ctx = await this.openRoute();
      if (!ctx) return;
      const step = engine.processClockTick(ctx.state, this.deps.clock.now(), ctx.config);
      if (step.events.length === 0 && !changedBeyondClock(ctx.state, step.nextState)) return;
      await this.commit(ctx, step);
    });
  }

  /** The OS crossed an armed arrival circle (possibly after a force-quit): feed a fresh fix, else just run the clocks. */
  async handleGeofenceEvent(regionId: string): Promise<void> {
    const fix = await settle(() => this.deps.location.getCurrentFix(GEOFENCE_FIX_TIMEOUT_MS), null);
    return this.enqueue(async () => {
      const ctx = await this.openRoute();
      if (!ctx) return;
      if (!getActiveStop(ctx.state)?.pins.some((pin) => pin.pinId === regionId)) {
        await this.syncGeofences(ctx.state, ctx.config, true);
        return;
      }
      const step = fix
        ? engine.processLocationPing(ctx.state, fix, ctx.config)
        : engine.processClockTick(ctx.state, this.deps.clock.now(), ctx.config);
      await this.commit(ctx, step);
    });
  }

  /**
   * Route heartbeat (Android 5-minute timer, expo-background-task every 15 minutes): a cached / low-power fix (else
   * the route's last recorded fix) plus battery and network go to the outbox, and the clocks catch up. Never starts
   * a high-accuracy GPS search; skipped only while the route has no coordinate at all.
   */
  async handleHeartbeat(): Promise<HeartbeatResult> {
    const [fix, batteryPercent, online] = [
      await settle(() => this.deps.location.getLowPowerFix(), null),
      await settle(() => this.deps.telemetry.getBatteryPercent(), null),
      await settle(() => this.deps.telemetry.isOnline(), false),
    ];
    return this.enqueue(async (): Promise<HeartbeatResult> => {
      const ctx = await this.openRoute();
      if (!ctx) return { status: "NO_ROUTE", flush: null };
      // Indoors the OS often has no cached fix: the engine's last fix keeps the live-map dot from turning Stale.
      const usable = fix && !fix.mocked && isValidFix(fix) ? fix : ctx.state.lastFix;
      const item = usable
        ? heartbeatToOutboxItem({ routePlanId: ctx.state.routePlanId, platform: ctx.state.platform, fix: usable, batteryPercent, online })
        : null;
      await this.commit(ctx, engine.processClockTick(ctx.state, this.deps.clock.now(), ctx.config), item ? [item] : []);
      return { status: item ? "SENT" : "NO_FIX", flush: online ? this.startFlush() : null };
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Lifecycle                                                                */
  /* ------------------------------------------------------------------------ */

  /**
   * App launch / reboot recovery for a signed-in MR: an open route catches its clocks up, then continuous tracking,
   * the active stop's geofences and the heartbeat are registered again. A downloaded bundle that has ended the
   * route closes it here. A session from an earlier IST day is cleared. With no bundle, a session left open
   * from before 23:30 IST is dropped.
   */
  restoreActiveRouteIfNeeded(): Promise<RestoreResult> {
    return this.enqueue(async (): Promise<RestoreResult> => {
      const ctx = await this.openRoute();
      if (!ctx) return { status: "NO_ROUTE" };
      const permissions = await settle(() => this.deps.location.getPermissions(), DENIED);
      if (!isLocationReady(permissions)) {
        this.publish(ctx.state, ctx.config, []);
        return { status: "BLOCKED", message: LOCATION_REQUIRED_MESSAGE };
      }
      await this.startHardware(ctx.config);
      await this.commit(ctx, engine.processClockTick(ctx.state, this.deps.clock.now(), ctx.config), [], true);
      this.refreshConfigInBackground(ctx.db);
      return { status: "RESTORED" };
    });
  }

  /** Kill-switch / sign-out: drops in-process timers and memory; the OS registrations are removed by the caller. */
  shutdown(): void {
    this.stopHeartbeatTimer();
    this.armedKey = undefined;
    this.armedPinIds = [];
    this.publish(null, { ...DEFAULT_TRACKER_CONFIG }, []);
  }

  /* ------------------------------------------------------------------------ */
  /* Internals                                                                */
  /* ------------------------------------------------------------------------ */

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<Context | null> {
    const userId = await this.deps.getUserId();
    if (!userId) return null;
    const db = await this.deps.getDb();
    const state = await loadTrackerState(db, userId);
    const config = await loadTrackerConfig(db);
    return { db, userId, state, config };
  }

  /**
   * The open route, or null after reconciling SQLite with the downloaded bundle, the IST calendar day, and the 23:30 IST cutoff.
   * A published null here means the route is really gone — callers must not keep rendering an older session.
   */
  private async openRoute(): Promise<OpenContext | null> {
    const ctx = await this.load();
    if (ctx) await this.applyServerLifecycle(ctx);
    if (ctx?.state?.status === "TRACKING") return ctx as OpenContext;
    await this.stopHardware();
    this.publish(ctx?.state ?? null, ctx?.config ?? this.snapshot.config, []);
    return null;
  }

  /**
   * Bundle ENDED always closes a local session. A session from an earlier IST day is cleared. Past 23:30 IST
   * on the same day, a session is dropped only when the bundle does not still have the route open and the
   * session itself began before the cutoff.
   */
  private async applyServerLifecycle(ctx: Context): Promise<void> {
    const state = ctx.state;
    if (state?.status !== "TRACKING") return;
    const nowMs = this.deps.clock.now().timestampMs;
    const phase = await loadCachedRoutePhase(ctx.db, ctx.userId, state.routePlanId, new Date(nowMs));
    if (phase === "ENDED") {
      const closed = engine.abandonRoute(state, nowMs);
      await this.commit(ctx, { nextState: closed.nextState, events: [] });
      return;
    }
    const survives = sessionSurvivesCutoff({ phase, startedAtMs: state.startedAtMs, nowMs, planMarkedStarted: false });
    if (!survives) {
      await clearTrackerState(ctx.db, ctx.userId);
      ctx.state = null;
    }
  }

  /** Engine actions run after a clock catch-up, so an alert that came due first is never skipped by a tap. */
  private userAction(
    act: (state: TrackerState, now: ClockTick) => TrackerStep,
    extraItems: readonly NewOutboxItem[] = [],
    effect?: TrackerCommitEffect,
  ): Promise<void> {
    return this.enqueue(async () => {
      const ctx = await this.load();
      if (ctx?.state?.status !== "TRACKING") throw new engine.TrackerInputError("ROUTE_ENDED", "The route has ended.");
      const now = this.deps.clock.now();
      const caughtUp = engine.processClockTick(ctx.state, now, ctx.config);
      let acted: TrackerStep;
      try {
        acted = act(caughtUp.nextState, now);
      } catch (err) {
        if (caughtUp.events.length > 0) await this.commit(ctx, caughtUp);
        throw err;
      }
      await this.commit(ctx, chain(caughtUp, acted), extraItems, false, effect);
    });
  }

  private async commit(
    ctx: Context,
    step: TrackerStep,
    extraItems: readonly NewOutboxItem[] = [],
    forceGeofences = false,
    effect?: TrackerCommitEffect,
  ): Promise<void> {
    await commitTrackerStep(ctx.db, ctx.userId, step, this.deps.outboxClock, extraItems, effect);
    ctx.state = step.nextState;
    await this.afterTransition(ctx, step.events, forceGeofences);
  }

  private async afterTransition(ctx: Context, events: readonly TrackerEvent[], forceGeofences: boolean): Promise<void> {
    if (ctx.state?.status === "TRACKING") {
      await this.syncGeofences(ctx.state, ctx.config, forceGeofences);
      this.ensureHeartbeatTimer(ctx.config);
    } else {
      // Every breadcrumb writer (20m location task, geofences, both heartbeats) stops the moment the route closes.
      await this.stopHardware();
    }
    this.publish(ctx.state, ctx.config, events);
    if (events.some((event) => FLUSH_ON.has(event.type))) void this.flushIfOnline();
  }

  private desiredRegions(state: TrackerState | null, config: TrackerConfig): GeofenceRegion[] {
    const stop = state?.status === "TRACKING" ? getActiveStop(state) : null;
    if (!state || !stop) return [];
    const radiusM = arrivalRadiusM(config, state.platform);
    return stop.pins.flatMap((pin) =>
      pin.location ? [{ identifier: pin.pinId, latitude: pin.location.lat, longitude: pin.location.lng, radiusM }] : [],
    );
  }

  /** Arms exactly the active stop's pin(s); a pin of any other stop is never armed. */
  private async syncGeofences(state: TrackerState | null, config: TrackerConfig, force: boolean): Promise<void> {
    const regions = this.desiredRegions(state, config);
    const key = JSON.stringify(regions);
    if (!force && key === this.armedKey) return;
    try {
      if (regions.length === 0) await this.deps.location.stopGeofencing();
      else await this.deps.location.startGeofencing(regions);
      this.armedKey = key;
      this.armedPinIds = regions.map((region) => region.identifier);
    } catch {
      this.armedKey = undefined;
    }
  }

  private async startHardware(config: TrackerConfig): Promise<void> {
    await this.deps.location.startContinuousUpdates({ distanceFilterM: config.trackingDistanceFilterM });
    await this.deps.backgroundTask.registerHeartbeat(this.deps.platform === "IOS" ? config.heartbeatIosMin : ANDROID_SAFETY_NET_MIN);
    this.ensureHeartbeatTimer(config);
  }

  private async stopHardware(): Promise<void> {
    this.stopHeartbeatTimer();
    await settle(() => this.deps.location.stopContinuousUpdates(), undefined);
    await settle(() => this.deps.location.stopGeofencing(), undefined);
    await settle(() => this.deps.backgroundTask.unregisterHeartbeat(), undefined);
    this.armedKey = JSON.stringify([]);
    this.armedPinIds = [];
  }

  /** Android only: the 5-minute heartbeat inside the foreground service (iPhone relies on expo-background-task). */
  private ensureHeartbeatTimer(config: TrackerConfig): void {
    if (this.deps.platform !== "ANDROID") return;
    const intervalMs = config.heartbeatAndroidMin * 60_000;
    if (this.heartbeatTimer !== null && this.heartbeatIntervalMs === intervalMs) return;
    this.stopHeartbeatTimer();
    this.heartbeatIntervalMs = intervalMs;
    this.heartbeatTimer = this.timers.setInterval(() => {
      void this.handleHeartbeat().catch(() => undefined);
    }, intervalMs);
  }

  private stopHeartbeatTimer(): void {
    if (this.heartbeatTimer === null) return;
    this.timers.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private startFlush(): Promise<void> {
    return this.deps.flushOutbox().then(
      () => undefined,
      () => undefined,
    );
  }

  private async flushIfOnline(): Promise<void> {
    if (await settle(() => this.deps.telemetry.isOnline(), false)) void this.startFlush();
  }

  private refreshConfigInBackground(db: SqlDatabase): void {
    if (this.deps.syncConfig) void this.deps.syncConfig(db).catch(() => undefined);
  }

  private publish(state: TrackerState | null, config: TrackerConfig, events: readonly TrackerEvent[]): void {
    this.snapshot = { state, config, armedPinIds: this.armedPinIds, lastEvents: events, hydrated: true };
    for (const listener of this.listeners) listener();
  }
}
