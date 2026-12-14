import { SyncBatchEnvelopeSchema, type SyncItem } from "@dravya/shared";

/**
 * Body for POST /api/sync/batch.
 *
 * Step 4.5 hangs `doctorVisitExecution`, `chemistAuditExecution`, or `didNotMeetDetails` on a VISIT_SUBMISSION
 * payload. `SyncBatchRequestSchema` is strict and predates those keys, so it would reject the batch. The server
 * lifts the keys off before that strict check and accepts the loose envelope. We validate the envelope (batch
 * size, uuid client ids, uniqueness) against a JSON copy, then send the original items so the keys survive.
 */
export function buildSyncBatchBody(items: readonly SyncItem[]): { items: readonly SyncItem[] } {
  const body = { items };
  SyncBatchEnvelopeSchema.parse(JSON.parse(JSON.stringify(body)) as unknown);
  return body;
}
