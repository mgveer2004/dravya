import {
  DoctorBundleMetadataSchema,
  LaunchSurveySummarySchema,
  ProductCatalogItemSchema,
  type DoctorBundleMetadata,
  type LaunchSurveySummary,
  type ProductCatalogItem,
} from "@dravya/shared";
import { MorningBundleResponseSchema, type MorningBundleResponse } from "../api/morning-bundle";
import { getApplicableLaunchSurvey } from "../features/visits/execution-engine";
import { inTransaction, type SqlDatabase } from "./sql";

/**
 * Step 4.5 read caches (migration v5): the morning bundle's catalog, launch surveys, and per-doctor form metadata.
 * Rebuildable. `completed_visit_stage` stays at MAX(local, server) only while a VISIT_SUBMISSION for that doctor
 * is still unflushed (PENDING or IN_FLIGHT). Otherwise the server stage replaces the local one, so a quarantine
 * or an admin re-seed can roll the phone back. Offline launch-survey completions are still unioned.
 */

const flag = (value: boolean) => (value ? 1 : 0);

function parseIdList(json: string): string[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function rememberDoctor(index: Map<string, string>, targetId: unknown, doctorId: unknown, targetType: unknown): void {
  if (targetType === "CHEMIST") return;
  if (typeof targetId !== "string" || typeof doctorId !== "string") return;
  index.set(targetId, doctorId);
}

function indexRoutePlans(payload: unknown, index: Map<string, string>): void {
  if (!isRecord(payload) || !Array.isArray(payload.route_plans)) return;
  for (const plan of payload.route_plans) {
    if (!isRecord(plan) || !Array.isArray(plan.stops)) continue;
    for (const stop of plan.stops) {
      if (!isRecord(stop) || !Array.isArray(stop.targets)) continue;
      for (const target of stop.targets) {
        if (!isRecord(target)) continue;
        rememberDoctor(index, target.id, target.doctor_id, target.target_type);
      }
    }
  }
}

function indexTracker(state: unknown, index: Map<string, string>): void {
  if (!isRecord(state) || !Array.isArray(state.stops)) return;
  for (const stop of state.stops) {
    if (!isRecord(stop) || !Array.isArray(stop.entities)) continue;
    for (const entity of stop.entities) {
      if (!isRecord(entity)) continue;
      rememberDoctor(index, entity.entityId, entity.subjectId, entity.targetType);
    }
  }
}

function indexAdHoc(payload: unknown, index: Map<string, string>): void {
  if (!isRecord(payload) || !Array.isArray(payload.targets)) return;
  for (const target of payload.targets) {
    if (!isRecord(target)) continue;
    rememberDoctor(index, target.route_stop_target_id, target.doctor_id, target.target_type);
  }
}

/** route_stop_target_id → doctor_id from the morning cache, ad-hoc stops, and the live tracker. */
async function targetDoctorIndex(db: SqlDatabase): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  const plans = await db.getAllAsync<{ payload_json: string }>("SELECT payload_json FROM cached_morning_prefetch", []);
  for (const row of plans) indexRoutePlans(readJson(row.payload_json), index);
  const adHoc = await db.getAllAsync<{ payload_json: string }>(
    "SELECT payload_json FROM local_outbox_queue WHERE event_type = 'AD_HOC_STOP_ADDED'",
    [],
  );
  for (const row of adHoc) indexAdHoc(readJson(row.payload_json), index);
  const trackers = await db.getAllAsync<{ state_json: string }>("SELECT state_json FROM tracker_state", []);
  for (const row of trackers) indexTracker(readJson(row.state_json), index);
  return index;
}

/** Doctors with a VISIT_SUBMISSION the server has not accepted yet. */
async function doctorsWithUnflushedVisits(db: SqlDatabase): Promise<Set<string>> {
  const visits = await db.getAllAsync<{ payload_json: string }>(
    `SELECT payload_json FROM local_outbox_queue
     WHERE event_type = 'VISIT_SUBMISSION' AND sync_status IN ('PENDING', 'IN_FLIGHT')`,
    [],
  );
  if (visits.length === 0) return new Set();
  const index = await targetDoctorIndex(db);
  const doctors = new Set<string>();
  for (const visit of visits) {
    const payload = readJson(visit.payload_json);
    const targetId = isRecord(payload) && typeof payload.route_stop_target_id === "string" ? payload.route_stop_target_id : "";
    const doctorId = index.get(targetId);
    if (doctorId) doctors.add(doctorId);
  }
  return doctors;
}

/** Server ids first, then local-only ids that the server has not acknowledged yet. */
function unionIds(server: readonly string[], local: readonly string[]): string[] {
  const seen = new Set(server);
  const merged = [...server];
  for (const id of local) {
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  return merged;
}

export async function saveVisitBundle(db: SqlDatabase, bundle: MorningBundleResponse): Promise<void> {
  const valid = MorningBundleResponseSchema.parse(bundle);
  const preserveStageFor = await doctorsWithUnflushedVisits(db);
  const existingSurveys = await db.getAllAsync<{ id: string; completed_chemist_ids_json: string }>(
    "SELECT id, completed_chemist_ids_json FROM launch_surveys",
    [],
  );
  const priorCompleted = new Map(existingSurveys.map((row) => [row.id, parseIdList(row.completed_chemist_ids_json)]));

  await inTransaction(db, async () => {
    await db.runAsync("DELETE FROM product_catalog", []);
    for (const product of valid.products) {
      await db.runAsync(
        `INSERT INTO product_catalog (id, name, category, default_competitors_json, is_active) VALUES (?, ?, ?, ?, 1)`,
        [product.id, product.name, product.category, JSON.stringify(product.defaultCompetitors)],
      );
    }

    await db.runAsync("DELETE FROM launch_surveys", []);
    for (const survey of valid.launchSurveys) {
      const completed = unionIds(survey.completedChemistIds, priorCompleted.get(survey.id) ?? []);
      await db.runAsync(
        `INSERT INTO launch_surveys
           (id, title, product_name, category_name, area_ids_json, starts_at, ends_at, completed_chemist_ids_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          survey.id,
          survey.title,
          survey.productName,
          survey.categoryName,
          JSON.stringify(survey.areaIds),
          survey.startsAt,
          survey.endsAt,
          JSON.stringify(completed),
        ],
      );
    }

    for (const [doctorId, meta] of Object.entries(valid.doctors)) {
      const preserve = preserveStageFor.has(doctorId) ? 1 : 0;
      await db.runAsync(
        `INSERT INTO doctor_execution_meta (doctor_id, completed_visit_stage, is_dispensing_doctor, has_whatsapp_number)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (doctor_id) DO UPDATE SET
           completed_visit_stage = CASE
             WHEN ? = 1 THEN MAX(doctor_execution_meta.completed_visit_stage, excluded.completed_visit_stage)
             ELSE excluded.completed_visit_stage
           END,
           is_dispensing_doctor = excluded.is_dispensing_doctor,
           has_whatsapp_number = excluded.has_whatsapp_number`,
        [doctorId, meta.completedVisitStage, flag(meta.isDispensingDoctor), flag(meta.hasWhatsappNumber), preserve],
      );
    }
  });
}

type ProductRow = { id: string; name: string; category: string; default_competitors_json: string };

/** Active catalog products, in name order. A row that no longer matches the shared schema is skipped. */
export async function getCachedProducts(db: SqlDatabase): Promise<ProductCatalogItem[]> {
  const rows = await db.getAllAsync<ProductRow>(
    `SELECT id, name, category, default_competitors_json FROM product_catalog WHERE is_active = 1 ORDER BY name, id`,
    [],
  );
  const products: ProductCatalogItem[] = [];
  for (const row of rows) {
    const parsed = ProductCatalogItemSchema.safeParse({
      id: row.id,
      name: row.name,
      category: row.category,
      defaultCompetitors: parseIdList(row.default_competitors_json),
    });
    if (parsed.success) products.push(parsed.data);
  }
  return products;
}

type SurveyRow = {
  id: string;
  title: string;
  product_name: string;
  category_name: string;
  area_ids_json: string;
  starts_at: string;
  ends_at: string;
  completed_chemist_ids_json: string;
};

async function loadLaunchSurveys(db: SqlDatabase): Promise<LaunchSurveySummary[]> {
  const rows = await db.getAllAsync<SurveyRow>(
    `SELECT id, title, product_name, category_name, area_ids_json, starts_at, ends_at, completed_chemist_ids_json
     FROM launch_surveys ORDER BY ends_at, id`,
    [],
  );
  const surveys: LaunchSurveySummary[] = [];
  for (const row of rows) {
    const parsed = LaunchSurveySummarySchema.safeParse({
      id: row.id,
      title: row.title,
      productName: row.product_name,
      categoryName: row.category_name,
      areaIds: parseIdList(row.area_ids_json),
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      completedChemistIds: parseIdList(row.completed_chemist_ids_json),
    });
    if (parsed.success) surveys.push(parsed.data);
  }
  return surveys;
}

/**
 * The launch survey this chemist should see: still inside its window, covering `areaId`, and not yet answered
 * for this shop. Surveys are considered in end-date order, matching the morning bundle.
 */
export async function getActiveLaunchSurveyForChemist(
  db: SqlDatabase,
  chemistId: string,
  areaId: string,
  now: Date = new Date(),
): Promise<LaunchSurveySummary | null> {
  const nowMs = now.getTime();
  const active = (await loadLaunchSurveys(db)).filter((survey) => {
    const starts = Date.parse(survey.startsAt);
    const ends = Date.parse(survey.endsAt);
    return Number.isFinite(starts) && Number.isFinite(ends) && starts <= nowMs && ends > nowMs;
  });
  return getApplicableLaunchSurvey(active, chemistId, areaId);
}

type DoctorRow = { completed_visit_stage: number; is_dispensing_doctor: number; has_whatsapp_number: number };

export async function getDoctorExecutionMeta(db: SqlDatabase, doctorId: string): Promise<DoctorBundleMetadata | null> {
  const row = await db.getFirstAsync<DoctorRow>(
    `SELECT completed_visit_stage, is_dispensing_doctor, has_whatsapp_number FROM doctor_execution_meta WHERE doctor_id = ?`,
    [doctorId],
  );
  if (!row) return null;
  const parsed = DoctorBundleMetadataSchema.safeParse({
    completedVisitStage: row.completed_visit_stage,
    isDispensingDoctor: row.is_dispensing_doctor === 1,
    hasWhatsappNumber: row.has_whatsapp_number === 1,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Optimistic profiling advance after a Doctor MET visit of stage 1..9 that is not a Visit 9 dispute.
 * `Math.min(9, Math.max(current, visitStage))`. Did Not Meet and stage 10 do not call this.
 * Inserted flags stay 0; an existing row keeps the flags the morning bundle wrote.
 */
export async function advanceDoctorCompletedStage(db: SqlDatabase, doctorId: string, visitStage: number): Promise<void> {
  if (!Number.isInteger(visitStage) || visitStage < 1 || visitStage > 9) return;
  await db.runAsync(
    `INSERT INTO doctor_execution_meta (doctor_id, completed_visit_stage, is_dispensing_doctor, has_whatsapp_number)
     VALUES (?, ?, 0, 0)
     ON CONFLICT (doctor_id) DO UPDATE SET
       completed_visit_stage = MIN(9, MAX(doctor_execution_meta.completed_visit_stage, excluded.completed_visit_stage))`,
    [doctorId, visitStage],
  );
}

/** Remembers that this chemist finished the survey, so it does not appear again while offline. */
export async function markLaunchSurveyChemistCompleted(db: SqlDatabase, surveyId: string, chemistId: string): Promise<void> {
  const row = await db.getFirstAsync<{ completed_chemist_ids_json: string }>(
    "SELECT completed_chemist_ids_json FROM launch_surveys WHERE id = ?",
    [surveyId],
  );
  if (!row) return;
  const ids = parseIdList(row.completed_chemist_ids_json);
  if (ids.includes(chemistId)) return;
  ids.push(chemistId);
  await db.runAsync("UPDATE launch_surveys SET completed_chemist_ids_json = ? WHERE id = ?", [JSON.stringify(ids), surveyId]);
}
