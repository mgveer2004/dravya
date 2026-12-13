import type { ClockTick, LocationPing } from "./types";

/**
 * Hardware seams of the Live Route Tracker. The runtime and the Sniper Ping only talk to these interfaces, so every
 * Pass 2 behavior runs in unit tests against in-memory fakes; ./expo-adapters holds the real Expo implementations.
 */

export type LocationPermissionStatus = {
  servicesEnabled: boolean;
  foreground: boolean;
  background: boolean;
};

export const isLocationReady = (status: LocationPermissionStatus): boolean =>
  status.servicesEnabled && status.foreground && status.background;

/** One armed arrival circle. `identifier` is the tracker pinId, so a geofence event maps straight back to its pin. */
export type GeofenceRegion = { identifier: string; latitude: number; longitude: number; radiusM: number };

export type ContinuousTrackingOptions = { distanceFilterM: number };

export type FixSubscription = { remove(): void };

export interface LocationHardwareAdapter {
  /** Reads the current grants without prompting (safe in a headless background wake-up). */
  getPermissions(): Promise<LocationPermissionStatus>;
  /** Foreground first, then background ("Allow all the time" / "Always"); never re-prompts a permanent denial. */
  requestPermissions(): Promise<LocationPermissionStatus>;
  /** Distance-filtered high-accuracy updates (Android foreground service + notification, iOS blue bar, auto-pause). */
  startContinuousUpdates(options: ContinuousTrackingOptions): Promise<void>;
  stopContinuousUpdates(): Promise<void>;
  /** Replaces every armed region with exactly these. */
  startGeofencing(regions: readonly GeofenceRegion[]): Promise<void>;
  stopGeofencing(): Promise<void>;
  /** Last cached or low-power network fix; never starts a high-accuracy GPS search. Null when none is available. */
  getLowPowerFix(): Promise<LocationPing | null>;
  /** One fresh fix after a geofence wake-up, falling back to the last cached one; null when neither arrives in time. */
  getCurrentFix(timeoutMs: number): Promise<LocationPing | null>;
  /** High-accuracy watch for the Sniper Ping. The caller must remove the subscription. */
  watchHighAccuracy(onFix: (fix: LocationPing) => void): Promise<FixSubscription>;
}

export interface DeviceTelemetryAdapter {
  /** 0–100, or null when the platform cannot report it. */
  getBatteryPercent(): Promise<number | null>;
  isOnline(): Promise<boolean>;
}

export interface BackgroundTaskAdapter {
  /** The expo-background-task heartbeat: iPhone's route heartbeat, Android's WorkManager safety net. */
  registerHeartbeat(minimumIntervalMin: number): Promise<void>;
  unregisterHeartbeat(): Promise<void>;
}

/** Wall time plus a monotonic reading that never moves backwards within one process. */
export type DeviceClock = { now(): ClockTick };
