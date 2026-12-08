import type { Tone } from "../components/home-ui";

export type SyncPillState = { label: string; tone: Tone; icon: "cloud-offline-outline" | "cloud-upload-outline" | "checkmark-circle-outline" };

/** `Synced ✓` (green) / `<N> Pending` (amber) / `Offline` (slate). Offline wins: nothing can be sent right now. */
export function resolveSyncPill(pending: number, isOnline: boolean | null): SyncPillState {
  if (isOnline === false) return { label: "Offline", tone: "slate", icon: "cloud-offline-outline" };
  if (pending > 0) return { label: `${pending} Pending`, tone: "warning", icon: "cloud-upload-outline" };
  return { label: "Synced ✓", tone: "success", icon: "checkmark-circle-outline" };
}
