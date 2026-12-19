import { useCallback } from "react";
import { PageScreen } from "../../components/page-screen";
import type { ActivityEntity } from "./activity-logs-helpers";
import { ActivityStateCard } from "./components/activity-state-card";
import { DetailHeaderCard } from "./components/detail-header-card";
import { LinkedChemistsSection } from "./components/linked-chemists-section";
import { VisitHistorySection } from "./components/visit-history-section";
import { toRecapTarget, type RecapTarget } from "./screen-model";
import { useActivityLogDetail } from "./use-activity-log-detail";
import { useOpenActivityLog } from "./use-open-activity-log";

export const INVALID_DETAIL_TITLE = "This activity log can't be opened";
export const INVALID_DETAIL_MESSAGE = "Go back and choose the doctor or chemist again.";

/**
 * Full-screen Activity Log of one doctor / chemist: profile header, `<` date `>` Visit History (last 8 visits), and for a
 * doctor with linked chemists, rows that open each chemist's own Activity Log above this one.
 */
export function ActivityLogDetailScreen({ target }: { target: RecapTarget | null }) {
  const detail = useActivityLogDetail(target);
  const openLog = useOpenActivityLog();
  const openChemist = useCallback((chemist: ActivityEntity) => openLog(toRecapTarget(chemist)), [openLog]);

  if (!target || !detail.header) {
    return (
      <PageScreen title="Activity Log" showBack>
        <ActivityStateCard kind="empty" title={INVALID_DETAIL_TITLE} message={INVALID_DETAIL_MESSAGE} />
      </PageScreen>
    );
  }

  return (
    <PageScreen title="Activity Log" showBack refreshing={detail.refreshing} onRefresh={detail.refresh}>
      <DetailHeaderCard header={detail.header} />
      <VisitHistorySection state={detail.recaps} onRetry={detail.retry} onOlder={detail.older} onNewer={detail.newer} />
      {target.kind === "doctor" && detail.linkedChemists.length > 0 ? <LinkedChemistsSection chemists={detail.linkedChemists} onOpen={openChemist} /> : null}
    </PageScreen>
  );
}
