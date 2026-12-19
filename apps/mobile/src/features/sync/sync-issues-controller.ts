import { inspectOutbox, type OutboxInspection } from "../../storage/outbox-inspect";
import { releaseOutboxBackoff, requeueOutboxItems } from "../../storage/outbox";
import type { SqlDatabase } from "../../storage/sql";
import { backoffRowIds, isRetryableFailure } from "./sync-issues-model";

export type SyncIssuesState = {
  status: "loading" | "ready" | "error";
  inspection: OutboxInspection | null;
  /** When `inspection` was read; the sheet formats retry times against it. */
  checkedAt: Date | null;
  /** `Sync & Retry Now` is running. */
  syncing: boolean;
  /** The one rejected row whose Retry is running. */
  retryingId: string | null;
};

export const INITIAL_SYNC_ISSUES_STATE: SyncIssuesState = { status: "loading", inspection: null, checkedAt: null, syncing: false, retryingId: null };

export const SYNC_QUEUE_READ_ERROR = "Couldn't read this phone's sync queue. Try again.";

/** The existing sync: OutboxFlusher.flushNow, or Home's Refresh Now (which flushes first). Errors are swallowed. */
export type RunSync = () => Promise<unknown>;

export type SyncIssuesController = {
  /** Re-reads the outbox (only the latest read may land). */
  refresh: () => Promise<void>;
  /** Clears automatic retry delays, puts retryable rejections back on the queue, runs the sync, re-reads. */
  syncNow: (sync: RunSync) => Promise<void>;
  /** Re-sends one rejected row, only when its rejection can succeed on a later try. */
  retry: (clientUuid: string, sync: RunSync) => Promise<void>;
  /** Drops any in-flight read (sheet unmount). */
  cancel: () => void;
  getState: () => SyncIssuesState;
};

/**
 * Drives the Sync Issues sheet over the existing outbox store. It never deletes or edits a record: it only calls the
 * store's own backoff release / requeue helpers and the existing sync, then reads the queue again.
 */
export function createSyncIssuesController(deps: {
  getDb: () => Promise<SqlDatabase>;
  inspect?: (db: SqlDatabase) => Promise<OutboxInspection>;
  now?: () => Date;
  onChange: (state: SyncIssuesState) => void;
}): SyncIssuesController {
  const inspect = deps.inspect ?? inspectOutbox;
  const now = deps.now ?? (() => new Date());
  let state = INITIAL_SYNC_ISSUES_STATE;
  let latest = 0;

  const set = (patch: Partial<SyncIssuesState>) => {
    state = { ...state, ...patch };
    deps.onChange(state);
  };

  const refresh = async () => {
    const id = ++latest;
    if (state.inspection === null) set({ status: "loading" });
    try {
      const inspection = await inspect(await deps.getDb());
      if (id === latest) set({ status: "ready", inspection, checkedAt: now() });
    } catch {
      if (id === latest) set({ status: "error" });
    }
  };

  const runSync = async (sync: RunSync) => {
    try {
      await sync();
    } catch {
      // The flusher keeps every row; the re-read below shows what is still waiting.
    }
  };

  const busy = () => state.syncing || state.retryingId !== null;

  return {
    refresh,
    syncNow: async (sync) => {
      if (busy()) return;
      set({ syncing: true });
      try {
        const db = await deps.getDb();
        const inspection = await inspect(db);
        const retryable = inspection.rows.filter((row) => row.sync_status === "FAILED" && isRetryableFailure(row.last_error)).map((row) => row.client_uuid);
        await releaseOutboxBackoff(db, backoffRowIds(inspection, now()));
        await requeueOutboxItems(db, retryable);
      } catch {
        // Still run the sync: it can drain whatever was already due.
      }
      await runSync(sync);
      await refresh();
      set({ syncing: false });
    },
    retry: async (clientUuid, sync) => {
      if (busy()) return;
      const row = state.inspection?.rows.find((candidate) => candidate.client_uuid === clientUuid);
      if (!row || row.sync_status !== "FAILED" || !isRetryableFailure(row.last_error)) return;
      set({ retryingId: clientUuid });
      try {
        await requeueOutboxItems(await deps.getDb(), [clientUuid]);
        await runSync(sync);
      } catch {
        // The row stays FAILED; the re-read below shows it unchanged.
      }
      await refresh();
      set({ retryingId: null });
    },
    cancel: () => {
      latest += 1;
    },
    getState: () => state,
  };
}
