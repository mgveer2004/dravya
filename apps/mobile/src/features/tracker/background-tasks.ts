import * as BackgroundTask from "expo-background-task";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { trackerRuntime } from "../../services/runtime";
import { expoDeviceClock, TRACKER_TASKS } from "./expo-adapters";
import { toLocationPing } from "./location-fix";

/**
 * Executors for every tracker task, defined at module scope: a headless Android / iOS wake-up (geofence after a
 * force-quit, WorkManager, BGTaskScheduler) evaluates this module before the OS delivers the event, so the task must
 * already be defined. Imported once, for its side effects, by src/app/_layout.tsx.
 */

type LocationTaskData = { locations: Location.LocationObject[] };
type GeofenceTaskData = { eventType: Location.GeofencingEventType; region: Location.LocationRegion };

/** Continuous 20m updates: every delivered fix (mock flag, accuracy, GNSS time kept) goes to the engine as one step. */
TaskManager.defineTask<LocationTaskData>(TRACKER_TASKS.location, async ({ data, error }) => {
  if (error || !data?.locations?.length) return;
  const receipt = expoDeviceClock.now();
  await trackerRuntime.handleLocationPings(data.locations.map((location) => toLocationPing(location, receipt))).catch(() => undefined);
});

/** Active-stop arrival circle: Enter or Exit wakes the tracker for a fresh fix (or a clock catch-up when none comes). */
TaskManager.defineTask<GeofenceTaskData>(TRACKER_TASKS.geofence, async ({ data, error }) => {
  const regionId = data?.region.identifier;
  if (error || !regionId) return;
  if (data.eventType !== Location.GeofencingEventType.Enter && data.eventType !== Location.GeofencingEventType.Exit) return;
  await trackerRuntime.handleGeofenceEvent(regionId).catch(() => undefined);
});

/** 15-minute expo-background-task: iPhone's route heartbeat and Android's safety net if the foreground service died. */
TaskManager.defineTask(TRACKER_TASKS.heartbeat, async () => {
  try {
    const result = await trackerRuntime.handleHeartbeat();
    await result.flush;
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});
