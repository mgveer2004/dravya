import type { Tone } from "../components/home-ui";

export type SyncPillState = {
  label: string;
  tone: Tone;
  icon: "cloud-offline-outline" | "cloud-upload-outline" | "checkmark-circle-outline" | "alert-circle-outline";
};

/** `Synced ✓` (green) / `<N> Pending` (amber) / `Sync failed` (amber) / `Offline` (slate). Offline wins. */
export function resolveSyncPill(pending: number, isOnline: boolean | null, failed = 0): SyncPillState {
  if (isOnline === false) return { label: "Offline", tone: "slate", icon: "cloud-offline-outline" };
  if (pending > 0) return { label: `${pending} Pending`, tone: "warning", icon: "cloud-upload-outline" };
  if (failed > 0) return { label: failed === 1 ? "Sync failed" : `Sync failed · ${failed}`, tone: "warning", icon: "alert-circle-outline" };
  return { label: "Synced ✓", tone: "success", icon: "checkmark-circle-outline" };
}
