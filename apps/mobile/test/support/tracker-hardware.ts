import type { DevicePlatform } from "@dravya/shared";
import type {
  BackgroundTaskAdapter,
  ContinuousTrackingOptions,
  DeviceClock,
  DeviceTelemetryAdapter,
  GeofenceRegion,
  LocationHardwareAdapter,
  LocationPermissionStatus,
} from "../../src/features/tracker/adapters";
import { TrackerRuntime } from "../../src/features/tracker/runtime";
import type { LatLng, LocationPing } from "../../src/features/tracker/types";
import { runMigrations } from "../../src/storage/database";
import type { SqlDatabase } from "../../src/storage/sql";
import { newUuid, wrapNodeSqlite } from "./fakes";
import { USER_ID } from "./home-fixtures";
import { MONO0, T0 } from "./tracker-fixtures";

export const GRANTED: LocationPermissionStatus = { servicesEnabled: true, foreground: true, background: true };

/** Lets every pending promise chain finish (the fakes and node:sqlite never touch real timers or I/O). */
export const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function freshTrackerDb(): Promise<SqlDatabase> {
  const db = wrapNodeSqlite(":memory:");
  await runMigrations(db);
  return db;
}

/** Wall + monotonic device clock the test moves by hand. */
export function createFakeClock(start: { wallMs: number; monotonicMs: number } = { wallMs: T0, monotonicMs: MONO0 }) {
  let wall = start.wallMs;
  let mono = start.monotonicMs;
  const clock: DeviceClock = { now: () => ({ timestampMs: wall, monotonicMs: mono }) };
  return {
    clock,
    get wallMs() {
      return wall;
    },
    get monotonicMs() {
      return mono;
    },
    advance(seconds: number) {
      wall += seconds * 1000;
      mono += seconds * 1000;
    },
    /** A reboot / new JS process: the monotonic source restarts from a low value. */
    restartProcess(monotonicMs = 1_000) {
      mono = monotonicMs;
    },
    fix(point: LatLng, opts: { accuracyM?: number; mocked?: boolean } = {}): LocationPing {
      return { lat: point.lat, lng: point.lng, accuracyM: opts.accuracyM ?? 8, mocked: opts.mocked ?? false, timestampMs: wall, monotonicMs: mono };
    },
  };
}

export type FakeClock = ReturnType<typeof createFakeClock>;

export function createFakeLocation() {
  const watchers = new Set<(fix: LocationPing) => void>();
  const fake = {
    permissions: { ...GRANTED } as LocationPermissionStatus,
    continuous: null as ContinuousTrackingOptions | null,
    armed: [] as GeofenceRegion[],
    /** The identifiers of every startGeofencing call, in order. */
    armHistory: [] as string[][],
    lowPowerFix: null as LocationPing | null,
    currentFix: null as LocationPing | null,
    /** Delivered synchronously while the watch is being registered (a fix already waiting in the OS). */
    immediateFix: null as LocationPing | null,
    failWatch: false,
    calls: { requestPermissions: 0, getPermissions: 0, lowPower: 0, currentFix: 0, watch: 0, removed: 0 },
    watchers,
    emit(fix: LocationPing) {
      for (const watcher of [...watchers]) watcher(fix);
    },
  };
  const adapter: LocationHardwareAdapter = {
    getPermissions: async () => {
      fake.calls.getPermissions += 1;
      return { ...fake.permissions };
    },
    requestPermissions: async () => {
      fake.calls.requestPermissions += 1;
      return { ...fake.permissions };
    },
    startContinuousUpdates: async (options) => {
      fake.continuous = { ...options };
    },
    stopContinuousUpdates: async () => {
      fake.continuous = null;
    },
    startGeofencing: async (regions) => {
      fake.armed = regions.map((region) => ({ ...region }));
      fake.armHistory.push(regions.map((region) => region.identifier));
    },
    stopGeofencing: async () => {
      fake.armed = [];
    },
    getLowPowerFix: async () => {
      fake.calls.lowPower += 1;
      return fake.lowPowerFix;
    },
    getCurrentFix: async () => {
      fake.calls.currentFix += 1;
      return fake.currentFix;
    },
    watchHighAccuracy: async (onFix) => {
      fake.calls.watch += 1;
      if (fake.failWatch) throw new Error("Location provider unavailable");
      watchers.add(onFix);
      if (fake.immediateFix) onFix(fake.immediateFix);
      return {
        remove: () => {
          fake.calls.removed += 1;
          watchers.delete(onFix);
        },
      };
    },
  };
  return { fake, adapter };
}

export type FakeLocation = ReturnType<typeof createFakeLocation>;

export function createFakeTelemetry(initial: { battery?: number | null; online?: boolean } = {}) {
  const telemetry = { battery: initial.battery ?? 80, online: initial.online ?? true };
  const adapter: DeviceTelemetryAdapter = {
    getBatteryPercent: async () => telemetry.battery,
    isOnline: async () => telemetry.online,
  };
  return { telemetry, adapter };
}

export function createFakeBackgroundTask() {
  const state = { registeredIntervalMin: null as number | null };
  const adapter: BackgroundTaskAdapter = {
    registerHeartbeat: async (minimumIntervalMin) => {
      state.registeredIntervalMin = minimumIntervalMin;
    },
    unregisterHeartbeat: async () => {
      state.registeredIntervalMin = null;
    },
  };
  return { state, adapter };
}

export function createFakeTimers() {
  const active = new Map<number, { callback: () => void; ms: number }>();
  let next = 1;
  return {
    active,
    timers: {
      setInterval: (callback: () => void, ms: number) => {
        const id = next++;
        active.set(id, { callback, ms });
        return id;
      },
      clearInterval: (handle: unknown) => {
        active.delete(handle as number);
      },
    },
    fireAll() {
      for (const { callback } of [...active.values()]) callback();
    },
  };
}

/** A TrackerRuntime over a real migrated SQLite database and in-memory hardware. */
export async function createRuntimeHarness(options: { platform?: DevicePlatform; db?: SqlDatabase; clock?: FakeClock; online?: boolean } = {}) {
  const db = options.db ?? (await freshTrackerDb());
  const clock = options.clock ?? createFakeClock();
  const location = createFakeLocation();
  const telemetry = createFakeTelemetry({ online: options.online });
  const background = createFakeBackgroundTask();
  const timers = createFakeTimers();
  const flushes = { count: 0 };
  const runtime = new TrackerRuntime({
    platform: options.platform ?? "ANDROID",
    getDb: async () => db,
    getUserId: async () => USER_ID,
    location: location.adapter,
    telemetry: telemetry.adapter,
    backgroundTask: background.adapter,
    clock: clock.clock,
    outboxClock: { newUuid, now: () => new Date(clock.wallMs) },
    flushOutbox: async () => {
      flushes.count += 1;
    },
    timers: timers.timers,
  });
  return { db, clock, location: location.fake, telemetry: telemetry.telemetry, background: background.state, timers, flushes, runtime };
}

export async function outboxTypes(db: SqlDatabase): Promise<string[]> {
  const rows = await db.getAllAsync<{ event_type: string }>("SELECT event_type FROM local_outbox_queue ORDER BY rowid", []);
  return rows.map((row) => row.event_type);
}

export const countOf = (types: readonly string[], type: string) => types.filter((candidate) => candidate === type).length;
