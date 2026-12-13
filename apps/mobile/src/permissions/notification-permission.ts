import { PermissionsAndroid, Platform } from "react-native";

export type NotificationPermissionResult = "GRANTED" | "DENIED" | "NOT_REQUIRED";

const ANDROID_13_API_LEVEL = 33;

/**
 * Android 13+ hides a foreground service's notification until POST_NOTIFICATIONS is granted (tracking itself keeps
 * running). Older Android and iOS need nothing here. Never re-prompts a permanent denial (the OS answers at once).
 */
export async function ensureAndroidNotificationPermission(): Promise<NotificationPermissionResult> {
  if (Platform.OS !== "android" || Number(Platform.Version) < ANDROID_13_API_LEVEL) return "NOT_REQUIRED";
  const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  if (await PermissionsAndroid.check(permission)) return "GRANTED";
  const result = await PermissionsAndroid.request(permission);
  return result === PermissionsAndroid.RESULTS.GRANTED ? "GRANTED" : "DENIED";
}
