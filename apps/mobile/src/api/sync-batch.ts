import { SyncBatchRequestSchema, type SyncBatchRequest, type SyncItem } from "@dravya/shared";

/**
 * Body for POST /api/sync/batch.
 *
 * Optional Step 4.5 forms (`doctorVisitExecution`, `chemistAuditExecution`, `didNotMeetDetails`) are part of
 * the VISIT_SUBMISSION payload. SyncBatchRequestSchema validates them and leaves a legacy payload without
 * those keys unchanged.
 */
export function buildSyncBatchBody(items: readonly SyncItem[]): SyncBatchRequest {
  return SyncBatchRequestSchema.parse({ items });
}
