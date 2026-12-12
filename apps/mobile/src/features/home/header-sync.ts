export type HeaderSyncState = {
  label: string;
  /** `success` = emerald "Synced", `warning` = amber (offline or records waiting). */
  tone: "success" | "warning";
  detail: string;
};

/**
 * The single-line pill in the MR home header.
 *   online, nothing queued   -> `Synced` (emerald)
 *   offline                  -> `Offline` / `Offline · N` (amber, N records waiting)
 *   online with a queue      -> `Syncing · N` (amber)
 * `isOnline === null` (NetInfo has not reported yet) is treated as online so the pill never flashes "Offline" on launch.
 */
export function resolveHeaderSync(pending: number, isOnline: boolean | null): HeaderSyncState {
  if (isOnline === false) {
    return {
      label: pending > 0 ? `Offline · ${pending}` : "Offline",
      tone: "warning",
      detail: pending > 0 ? `You're offline. ${pending} record${pending === 1 ? "" : "s"} will send automatically when you're back online.` : "You're offline. Your work is saved on this phone and will sync when you're back online.",
    };
  }
  if (pending > 0) {
    return {
      label: `Syncing · ${pending}`,
      tone: "warning",
      detail: `${pending} record${pending === 1 ? "" : "s"} waiting to send. Tap Refresh Now to send them immediately.`,
    };
  }
  return { label: "Synced", tone: "success", detail: "All your records are synced." };
}
