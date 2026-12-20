import type { FlushStopReason } from "../../sync/outbox-flusher";
import { isRetryableFailure } from "../sync/sync-issues-model";

export type HeaderSyncInput = {
  /** Every unsent outbox row (business records + GPS telemetry). */
  pending: number;
  /** LOCATION_PING / LOCATION_HEARTBEAT rows inside `pending`. */
  pendingGps: number;
  isOnline: boolean | null;
  failed?: number;
  failedCode?: string | null;
  /** A sync request is in flight right now. */
  syncing?: boolean;
  /** How the last finished sync attempt ended; null before the first one. */
  lastSyncStop?: FlushStopReason | null;
};

export type HeaderSyncState = {
  label: string;
  /** `success` = emerald "Synced", `warning` = amber (offline, waiting or rejected records). */
  tone: "success" | "warning";
  detail: string;
  /** Visits, POBs, samples, route events, new doctors / chemists, consent… waiting to send. */
  workPending: number;
  /** Background GPS points (route breadcrumbs + heartbeats) waiting to send. */
  gpsPending: number;
};

const FAILED_ATTEMPT: ReadonlySet<FlushStopReason> = new Set(["NETWORK", "SERVER", "AUTH"]);

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "3 work records and 42 GPS points" — only the parts that are non-zero. */
export function describePending(work: number, gps: number): string {
  const parts = [
    work > 0 ? plural(work, "work record", "work records") : null,
    gps > 0 ? plural(gps, "GPS point", "GPS points") : null,
  ].filter((part): part is string => part !== null);
  return parts.join(" and ");
}

/**
 * The single-line sync pill on MR Home and Profile, and the Sync Status sheet text. The count on the pill is business
 * records only: background GPS points are listed in the sheet but never inflate the pill.
 *   offline                         -> `Offline` / `Offline · N pending`
 *   a sync request running          -> `Syncing…`
 *   records waiting (idle / failed) -> `Pending` / `Pending · N`
 *   a record rejected for good      -> `Sync failed` (a rejected row is not pending, so it must not read as Synced)
 *   nothing waiting                 -> `Synced`
 * `isOnline === null` (NetInfo has not reported yet) is treated as online so the pill never flashes "Offline" on launch.
 */
export function resolveHeaderSync(input: HeaderSyncInput): HeaderSyncState {
  const gpsPending = Math.max(0, Math.min(input.pendingGps, input.pending));
  const workPending = Math.max(0, input.pending - gpsPending);
  const total = workPending + gpsPending;
  const failed = input.failed ?? 0;
  const waiting = describePending(workPending, gpsPending);
  const counts = { workPending, gpsPending };

  if (input.isOnline === false) {
    return {
      label: workPending > 0 ? `Offline · ${workPending} pending` : "Offline",
      tone: "warning",
      detail:
        total > 0
          ? `You're offline. ${waiting} ${total === 1 ? "is" : "are"} saved on this phone and will send automatically when you're back online.`
          : "You're offline. Your work is saved on this phone and will sync when you're back online.",
      ...counts,
    };
  }
  if (input.syncing === true && total > 0) {
    return { label: "Syncing…", tone: "warning", detail: `Sending ${waiting} now.`, ...counts };
  }
  if (total > 0) {
    const lastFailed = input.lastSyncStop != null && FAILED_ATTEMPT.has(input.lastSyncStop);
    return {
      label: workPending > 0 ? `Pending · ${workPending}` : "Pending",
      tone: "warning",
      detail: lastFailed
        ? `Couldn't reach the Dravya server on the last try. ${waiting} ${total === 1 ? "is" : "are"} saved on this phone and will retry automatically.`
        : `${waiting} waiting to send. Tap Refresh Now to send ${total === 1 ? "it" : "them"} immediately.`,
      ...counts,
    };
  }
  if (failed > 0) {
    const code = input.failedCode ?? null;
    const named = code ? ` (${code})` : "";
    const records = plural(failed, "record", "records");
    return {
      label: failed === 1 ? "Sync failed" : `Sync failed · ${failed}`,
      tone: "warning",
      detail: isRetryableFailure(code)
        ? `${records} could not be sent${named}. Tap Refresh Now to retry.`
        : `${records} rejected by the server${named}. Open Sync Status to inspect, or tap Refresh Now to update today's route.`,
      ...counts,
    };
  }
  return { label: "Synced", tone: "success", detail: "All your records are synced.", ...counts };
}
