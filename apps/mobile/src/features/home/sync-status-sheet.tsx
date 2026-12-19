import { SyncIssuesModal } from "../sync/components/sync-issues-modal";
import { useSyncIssues } from "../sync/use-sync-issues";
import type { HeaderSyncState } from "./header-sync";

type SyncStatusSheetProps = {
  visible: boolean;
  sync: HeaderSyncState & { isOnline: boolean | null };
  refreshing: boolean;
  /** Home's Refresh Now: flushes the outbox, then re-downloads today's data. */
  onRefreshNow: () => Promise<void>;
  onClose: () => void;
};

/** The one Sync Status sheet (Home pill and Profile row): the live outbox, rejected records first, with Sync & Retry Now. */
export function SyncStatusSheet({ visible, sync, refreshing, onRefreshNow, onClose }: SyncStatusSheetProps) {
  const issues = useSyncIssues(visible, onRefreshNow);
  return (
    <SyncIssuesModal
      visible={visible}
      status={sync}
      isOnline={sync.isOnline}
      state={issues.state}
      refreshing={refreshing}
      onSyncNow={issues.syncNow}
      onRetry={issues.retry}
      onReload={issues.reload}
      onClose={onClose}
    />
  );
}
