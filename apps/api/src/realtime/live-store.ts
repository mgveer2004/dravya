import { LIVE_MAP_MOVING_METERS, type LiveMapPin, type LiveMapStatus } from "@dravya/shared";
import { haversineMeters } from "../routes/field-common.ts";
import type { LiveThresholds, MrLiveSnapshot, PositionState } from "./types.ts";

export const DEFAULT_THRESHOLDS: LiveThresholds = {
  staleAndroidMin: 15,
  staleIosMin: 20,
  movingMeters: LIVE_MAP_MOVING_METERS,
};

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** Start (UTC ms) of the IST calendar day containing `nowMs`. */
export function istDayStartMs(nowMs: number): number {
  return Math.floor((nowMs + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
}

const iso = (ms: number) => new Date(ms).toISOString();

export type LiveStore = {
  readonly size: number;
  get(mrUserId: string): PositionState | undefined;
  /** Moves the MR's position forward (newest device fix wins) and refreshes route flags + last-seen. */
  apply(snapshot: MrLiveSnapshot, seenAtMs: number): PositionState;
  thresholds(): LiveThresholds;
  setThresholds(next: LiveThresholds): void;
  /**
   * Master Guide §14, exactly in this order: ROUTE_ENDED -> AT_STOP -> MOVING -> IDLE -> STALE.
   * MOVING / IDLE need a fresh update; "fresh" means inside the platform's stale window (15 min Android, 20 min iPhone).
   */
  statusOf(state: PositionState, nowMs: number): LiveMapStatus;
  toPin(state: PositionState, nowMs: number, overrides?: { mrName?: string; asmUserId?: string | null }): LiveMapPin;
  /** Drops positions older than today's IST day (the map only shows today's routes). */
  prune(nowMs: number): number;
  clear(): void;
};

export function createLiveStore(initial: LiveThresholds = DEFAULT_THRESHOLDS): LiveStore {
  const positions = new Map<string, PositionState>();
  let current = initial;

  const statusOf = (state: PositionState, nowMs: number): LiveMapStatus => {
    if (state.routeEnded) return "ROUTE_ENDED";
    if (state.atStop) return "AT_STOP";
    const staleMinutes = state.platform === "IOS" ? current.staleIosMin : current.staleAndroidMin;
    const fresh = nowMs - state.lastSeenAtMs <= staleMinutes * 60_000;
    if (fresh && state.movedMeters >= current.movingMeters) return "MOVING";
    if (fresh) return "IDLE";
    return "STALE";
  };

  return {
    get size() {
      return positions.size;
    },
    get: (mrUserId) => positions.get(mrUserId),

    apply(snapshot, seenAtMs) {
      const existing = positions.get(snapshot.mrUserId);
      const newer = !existing || snapshot.occurredAtMs >= existing.occurredAtMs;

      const base = newer
        ? {
            routePlanId: snapshot.routePlanId,
            pingKind: snapshot.pingKind,
            latitude: snapshot.latitude,
            longitude: snapshot.longitude,
            accuracyMeters: snapshot.accuracyMeters,
            batteryPercent: snapshot.batteryPercent,
            networkStatus: snapshot.networkStatus,
            platform: snapshot.platform,
            occurredAtMs: snapshot.occurredAtMs,
            recordedAtMs: snapshot.recordedAtMs,
            syncLagSeconds: snapshot.syncLagSeconds,
            movedMeters: snapshot.previous
              ? haversineMeters(snapshot.previous.latitude, snapshot.previous.longitude, snapshot.latitude, snapshot.longitude)
              : (existing?.movedMeters ?? 0),
          }
        : {
            routePlanId: existing.routePlanId,
            pingKind: existing.pingKind,
            latitude: existing.latitude,
            longitude: existing.longitude,
            accuracyMeters: existing.accuracyMeters,
            batteryPercent: existing.batteryPercent,
            networkStatus: existing.networkStatus,
            platform: existing.platform,
            occurredAtMs: existing.occurredAtMs,
            recordedAtMs: existing.recordedAtMs,
            syncLagSeconds: existing.syncLagSeconds,
            movedMeters: existing.movedMeters,
          };

      const next: PositionState = {
        mrUserId: snapshot.mrUserId,
        mrName: snapshot.mrName,
        asmUserId: snapshot.asmUserId,
        ...base,
        lastSeenAtMs: Math.max(existing?.lastSeenAtMs ?? 0, seenAtMs),
        routeEnded: snapshot.routeEnded,
        atStop: snapshot.atStop,
      };
      positions.set(next.mrUserId, next);
      return next;
    },

    thresholds: () => current,
    setThresholds(next) {
      current = next;
    },

    statusOf,


    toPin(state, nowMs, overrides = {}) {
      return {
        mr_user_id: state.mrUserId,
        mr_name: overrides.mrName ?? state.mrName,
        asm_user_id: overrides.asmUserId !== undefined ? overrides.asmUserId : state.asmUserId,
        route_plan_id: state.routePlanId,
        ping_kind: state.pingKind,
        latitude: state.latitude,
        longitude: state.longitude,
        accuracy_meters: state.accuracyMeters,
        battery_percent: state.batteryPercent,
        network_status: state.networkStatus,
        platform: state.platform,
        occurred_at: iso(state.occurredAtMs),
        recorded_at: iso(state.recordedAtMs),
        sync_lag_seconds: state.syncLagSeconds,
        status: statusOf(state, nowMs),
        last_seen_at: iso(state.lastSeenAtMs),
      };
    },

    prune(nowMs) {
      const cutoff = istDayStartMs(nowMs);
      let removed = 0;
      for (const [id, state] of positions) {
        if (state.occurredAtMs < cutoff) {
          positions.delete(id);
          removed += 1;
        }
      }
      return removed;
    },

    clear() {
      positions.clear();
    },
  };
}
