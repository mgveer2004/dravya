import NetInfo from "@react-native-community/netinfo";
import * as BackgroundTask from "expo-background-task";
import * as Battery from "expo-battery";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { checkAlwaysOnLocationStatus, ensureAlwaysOnLocation, type AlwaysOnLocationStatus } from "../../permissions/location-guard";
import { colors } from "../../theme/tokens";
import type {
  BackgroundTaskAdapter,
  DeviceClock,
  DeviceTelemetryAdapter,
  LocationHardwareAdapter,
  LocationPermissionStatus,
} from "./adapters";
import { toLocationPing } from "./location-fix";
import type { LocationPing } from "./types";

/** TaskManager task names; ./background-tasks defines their executors at module scope. */
export const TRACKER_TASKS = {
  location: "dravya.tracker.location",
  geofence: "dravya.tracker.geofence",
  heartbeat: "dravya.tracker.heartbeat",
} as const;

const LOW_POWER_FIX_TIMEOUT_MS = 10_000;

/**
 * performance.now() is monotonic within the JS process; anchoring it to the wall clock once at load keeps readings
 * comparable across app restarts (the engine falls back to the wall-clock delta once if a reading goes backwards).
 */
const PROCESS_ANCHOR_MS = Date.now() - performance.now();

export const expoDeviceClock: DeviceClock = {
  now: () => ({ timestampMs: Date.now(), monotonicMs: PROCESS_ANCHOR_MS + performance.now() }),
};

const toPing = (location: Location.LocationObject): LocationPing => toLocationPing(location, expoDeviceClock.now());

const toPermissions = (status: AlwaysOnLocationStatus): LocationPermissionStatus => ({
  servicesEnabled: status.servicesEnabled,
  foreground: status.foregroundGranted,
  background: status.backgroundGranted,
});

/** Resolves null when the work fails or outlasts the timeout; the timer never outlives the race. */
async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([work.catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const lastKnownFix = async (): Promise<LocationPing | null> => {
  const last = await Location.getLastKnownPositionAsync().catch(() => null);
  return last ? toPing(last) : null;
};

export const expoLocationAdapter: LocationHardwareAdapter = {
  getPermissions: async () => toPermissions(await checkAlwaysOnLocationStatus()),
  requestPermissions: async () => toPermissions(await ensureAlwaysOnLocation()),

  async startContinuousUpdates({ distanceFilterM }) {
    await Location.startLocationUpdatesAsync(TRACKER_TASKS.location, {
      accuracy: Location.Accuracy.High,
      distanceInterval: distanceFilterM,
      pausesUpdatesAutomatically: true,
      activityType: Location.ActivityType.Other,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: "Dravya route is active",
        notificationBody: "Your field route is being tracked until you tap End Route.",
        notificationColor: colors.brand,
        killServiceOnDestroy: false,
      },
    });
  },

  async stopContinuousUpdates() {
    if (await Location.hasStartedLocationUpdatesAsync(TRACKER_TASKS.location)) {
      await Location.stopLocationUpdatesAsync(TRACKER_TASKS.location);
    }
  },

  async startGeofencing(regions) {
    if (await Location.hasStartedGeofencingAsync(TRACKER_TASKS.geofence)) await Location.stopGeofencingAsync(TRACKER_TASKS.geofence);
    await Location.startGeofencingAsync(
      TRACKER_TASKS.geofence,
      regions.map((region) => ({
        identifier: region.identifier,
        latitude: region.latitude,
        longitude: region.longitude,
        radius: region.radiusM,
        notifyOnEnter: true,
        notifyOnExit: true,
      })),
    );
  },

  async stopGeofencing() {
    if (await Location.hasStartedGeofencingAsync(TRACKER_TASKS.geofence)) await Location.stopGeofencingAsync(TRACKER_TASKS.geofence);
  },

  async getLowPowerFix() {
    const cached = await lastKnownFix();
    if (cached) return cached;
    const network = await withTimeout(Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }), LOW_POWER_FIX_TIMEOUT_MS);
    return network ? toPing(network) : null;
  },

  async getCurrentFix(timeoutMs) {
    const fresh = await withTimeout(Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }), timeoutMs);
    return fresh ? toPing(fresh) : lastKnownFix();
  },

  async watchHighAccuracy(onFix) {
    const subscription = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0, mayShowUserSettingsDialog: false },
      (location) => onFix(toPing(location)),
    );
    return { remove: () => subscription.remove() };
  },
};

export const expoTelemetryAdapter: DeviceTelemetryAdapter = {
  async getBatteryPercent() {
    const level = await Battery.getBatteryLevelAsync();
    return level >= 0 ? Math.round(level * 100) : null;
  },
  async isOnline() {
    const net = await NetInfo.fetch();
    return net.isConnected === true && net.isInternetReachable !== false;
  },
};

export const expoBackgroundTaskAdapter: BackgroundTaskAdapter = {
  async registerHeartbeat(minimumIntervalMin) {
    if ((await BackgroundTask.getStatusAsync()) !== BackgroundTask.BackgroundTaskStatus.Available) return;
    await BackgroundTask.registerTaskAsync(TRACKER_TASKS.heartbeat, { minimumInterval: minimumIntervalMin });
  },
  async unregisterHeartbeat() {
    if (await TaskManager.isTaskRegisteredAsync(TRACKER_TASKS.heartbeat)) await BackgroundTask.unregisterTaskAsync(TRACKER_TASKS.heartbeat);
  },
};
