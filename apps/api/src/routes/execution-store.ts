import type { ShelfStock } from "@dravya/shared";
import type { DbClient } from "../db/types.ts";
import type { TargetRow } from "./field-closing.ts";
import { FieldReject } from "./field-common.ts";

/**
 * Everything a Step 4.5 recorder needs; runs inside the sync item's savepoint (a FieldReject rolls it all back).
 * `jointVisitWindowMinutes`: a MET joint visit synced later than this after form submission is born EXPIRED_SOLO.
 */
export type ExecutionCtx = { client: DbClient; userId: string; jointVisitWindowMinutes: number };
/** `gpsMocked`: the device reported a mock-location fix for this visit (VISIT_SUBMISSION.gpsMocked). */
export type ExecutionVisit = { clientUuid: string; occurredAt: string; target: TargetRow; gpsMocked: boolean };

/** Every referenced product must exist in the active catalog. */
export async function assertActiveProducts(client: DbClient, ids: readonly string[]): Promise<void> {
  const distinct = [...new Set(ids)];
  if (distinct.length === 0) return;
  const { rows } = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM public.products WHERE id = ANY($1::uuid[]) AND is_active",
    [distinct],
  );
  if (rows[0]?.n !== distinct.length) throw new FieldReject("VALIDATION_FAILED");
}

export async function isJointVisitDay(client: DbClient, routePlanId: string): Promise<boolean> {
  const { rows } = await client.query<{ is_joint_visit_day: boolean }>(
    "SELECT is_joint_visit_day FROM public.route_plans WHERE id = $1",
    [routePlanId],
  );
  return rows[0]?.is_joint_visit_day === true;
}

/** Shelf stock rows hang off exactly one parent: a chemist audit or a dispensing doctor's visit log. */
export async function insertShelfStocks(
  client: DbClient,
  parent: { chemistAuditId: string } | { doctorVisitLogId: string },
  rows: readonly ShelfStock[],
): Promise<void> {
  if (rows.length === 0) return;
  const [auditId, logId] = "chemistAuditId" in parent ? [parent.chemistAuditId, null] : [null, parent.doctorVisitLogId];
  await client.query(
    `INSERT INTO public.chemist_shelf_stocks (chemist_audit_id, doctor_visit_log_id, product_id, status, shelf_units)
     SELECT $1::uuid, $2::uuid, u.product_id, u.status, u.shelf_units
     FROM unnest($3::uuid[], $4::text[], $5::integer[]) AS u(product_id, status, shelf_units)`,
    [auditId, logId, rows.map((r) => r.productId), rows.map((r) => r.status), rows.map((r) => r.shelfUnits ?? null)],
  );
}
