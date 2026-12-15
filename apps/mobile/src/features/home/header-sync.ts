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
 *   online, a record rejected -> `Sync failed` (amber). A rejected row is not pending, so it must not read as Synced.
 * `isOnline === null` (NetInfo has not reported yet) is treated as online so the pill never flashes "Offline" on launch.
 */
export function resolveHeaderSync(pending: number, isOnline: boolean | null, failed = 0, failedCode: string | null = null): HeaderSyncState {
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
  if (failed > 0) {
    const named = failedCode ? ` (${failedCode})` : "";
    return {
      label: failed === 1 ? "Sync failed" : `Sync failed · ${failed}`,
      tone: "warning",
      detail: `${failed} record${failed === 1 ? "" : "s"} could not be sent${named}. Tap Refresh Now to retry.`,
    };
  }
  return { label: "Synced", tone: "success", detail: "All your records are synced." };
}
