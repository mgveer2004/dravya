import * as TaskManager from "expo-task-manager";

/**
 * Stops every registered background task (the Live Route Tracker's 20m location updates, geofences and heartbeat),
 * so this stays the single kill-switch hook.
 */
export async function stopAllBackgroundTasks(): Promise<void> {
  if (!(await TaskManager.isAvailableAsync())) return;
  await TaskManager.unregisterAllTasksAsync();
}
