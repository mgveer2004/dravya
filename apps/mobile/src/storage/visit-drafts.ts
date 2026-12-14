import type { SqlDatabase } from "./sql";

/**
 * Crash-safe visit form drafts (migration v5). One open draft per route-plan target.
 * `form_opened_at` is set once, when the draft is created, and never moved: closing and reopening the sheet
 * must not restart the speed-tap clock.
 */

export type VisitDraftEntityType = "DOCTOR" | "CHEMIST";

export type VisitFormDraft = {
  routePlanId: string;
  entityId: string;
  entityType: VisitDraftEntityType;
  formOpenedAt: string;
  draftJson: string;
  updatedAt: string;
};

type DraftRow = {
  route_plan_id: string;
  entity_id: string;
  entity_type: string;
  form_opened_at: string;
  draft_json: string;
  updated_at: string;
};

const DRAFT_COLUMNS = "route_plan_id, entity_id, entity_type, form_opened_at, draft_json, updated_at";

function toDraft(row: DraftRow): VisitFormDraft {
  if (row.entity_type !== "DOCTOR" && row.entity_type !== "CHEMIST") {
    throw new Error("Invalid visit draft entity type");
  }
  return {
    routePlanId: row.route_plan_id,
    entityId: row.entity_id,
    entityType: row.entity_type,
    formOpenedAt: row.form_opened_at,
    draftJson: row.draft_json,
    updatedAt: row.updated_at,
  };
}

async function readDraft(db: SqlDatabase, routePlanId: string, entityId: string): Promise<VisitFormDraft | null> {
  const row = await db.getFirstAsync<DraftRow>(
    `SELECT ${DRAFT_COLUMNS} FROM visit_form_drafts WHERE route_plan_id = ? AND entity_id = ?`,
    [routePlanId, entityId],
  );
  return row ? toDraft(row) : null;
}

/**
 * Returns the existing draft for `(routePlanId, entityId)` with its original `formOpenedAt`, or inserts one
 * stamped with `nowIso`. A concurrent insert loses on the primary key and reads the winner's open time.
 */
export async function loadOrStartVisitDraft(
  db: SqlDatabase,
  input: { routePlanId: string; entityId: string; entityType: VisitDraftEntityType; nowIso: string },
): Promise<VisitFormDraft> {
  const existing = await readDraft(db, input.routePlanId, input.entityId);
  if (existing) return existing;
  await db.runAsync(
    `INSERT INTO visit_form_drafts (route_plan_id, entity_id, entity_type, form_opened_at, draft_json, updated_at)
     VALUES (?, ?, ?, ?, '{}', ?)
     ON CONFLICT (route_plan_id, entity_id) DO NOTHING`,
    [input.routePlanId, input.entityId, input.entityType, input.nowIso, input.nowIso],
  );
  const created = await readDraft(db, input.routePlanId, input.entityId);
  if (!created) throw new Error("Visit draft was not created");
  return created;
}

/** Replaces the draft body and `updated_at`. Does not move `form_opened_at`. */
export async function saveVisitDraft(
  db: SqlDatabase,
  input: { routePlanId: string; entityId: string; draftJson: string; nowIso: string },
): Promise<void> {
  const { changes } = await db.runAsync(
    `UPDATE visit_form_drafts SET draft_json = ?, updated_at = ? WHERE route_plan_id = ? AND entity_id = ?`,
    [input.draftJson, input.nowIso, input.routePlanId, input.entityId],
  );
  if (changes === 0) throw new Error("No visit draft to save");
}

/** Drops the draft after the visit commits. A missing row is a no-op. */
export async function deleteVisitDraft(db: SqlDatabase, input: { routePlanId: string; entityId: string }): Promise<void> {
  await db.runAsync("DELETE FROM visit_form_drafts WHERE route_plan_id = ? AND entity_id = ?", [input.routePlanId, input.entityId]);
}
