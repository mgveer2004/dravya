import * as TaskManager from "expo-task-manager";

/**
 * Stops every registered background task (location updates, heartbeats). Step 4.1 registers none yet; Step 4.5
 * route tracking registers its tasks through TaskManager, so this stays the single kill-switch hook.
 */
export async function stopAllBackgroundTasks(): Promise<void> {
  if (!(await TaskManager.isAvailableAsync())) return;
  await TaskManager.unregisterAllTasksAsync();
}
