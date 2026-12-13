import {
  ChemistLinkTierSchema,
  CustomerStatusSchema,
  DoctorCategorySchema,
  DoctorGenderSchema,
  DoctorQualificationSchema,
  MAX_INITIAL_LINKS,
  MeBootstrapResponseSchema,
  OpdWindowSchema,
  SafeUserSchema,
} from "@dravya/shared";
import { z } from "zod";
import type { SqlDatabase } from "./sql";

const territoryDraftShape = {
  state_id: z.string().max(64).nullable(),
  city_id: z.string().max(64).nullable(),
  area_id: z.string().max(64).nullable(),
  micro_area_id: z.string().max(64).nullable(),
  saved_at: z.iso.datetime({ offset: true }),
};

/** Fields added with the 5-section forms default, so a draft saved by an older build still restores. */
const draftText = (max: number) => z.string().max(max).default("");
const draftLinks = z.array(z.strictObject({ partner_id: z.string().max(64), tier: ChemistLinkTierSchema })).max(MAX_INITIAL_LINKS).default([]);

/** Keys in the encrypted app_meta table, each with the schema its value must satisfy on read and write. */
export const APP_META = {
  /** Last good GET /api/auth/me + GET /api/me, for offline cold starts. */
  sessionSnapshot: {
    key: "session_snapshot",
    schema: z.strictObject({
      auth_user: SafeUserSchema,
      bootstrap: MeBootstrapResponseSchema.nullable(),
      fetched_at: z.iso.datetime({ offset: true }),
    }),
  },
  /** User whose data this database holds; a different user signing in on the handset gets a fresh database. */
  ownerUserId: { key: "owner_user_id", schema: z.uuid() },
  batteryGuideCompleted: { key: "battery_guide_completed", schema: z.boolean() },
  /** Last GET /api/tracking-settings (system_settings key → value), read by the Live Route Tracker offline. */
  trackingSettings: {
    key: "tracking_settings",
    schema: z.strictObject({
      values: z.record(z.string().min(1).max(64), z.json()),
      fetched_at: z.iso.datetime({ offset: true }),
    }),
  },
  /** Employee DPDP shift-location notice acknowledgement (see src/session/dpdp-notice.ts). */
  dpdpNoticeAcceptance: {
    key: "dpdp_notice_acceptance",
    schema: z.strictObject({
      user_id: z.uuid(),
      notice_version: z.string().min(1).max(32),
      accepted_at: z.iso.datetime({ offset: true }),
    }),
  },
  /**
   * Unsaved "+ Add Doctor" / "+ Add Chemist" form text and choices. Deliberately never holds any coordinates (the live
   * GPS pin or a joined hospital's pin) nor the DPDP consent ticks: a pin must be captured live
   * and consent must be freshly given by the person, so both are re-done on restore.
   */
  addDoctorDraft: {
    key: "add_doctor_draft",
    schema: z.strictObject({
      ...territoryDraftShape,
      full_name: z.string().max(120),
      gender: DoctorGenderSchema.nullable().default(null),
      qualification: DoctorQualificationSchema.nullable().default(null),
      specialty: z.string().max(120),
      facility_name: z.string().max(160),
      medical_reg_number: draftText(40),
      is_dispensing: z.boolean().nullable().default(null),
      opd_window: OpdWindowSchema.nullable().default(null),
      phone: draftText(24),
      whatsapp_number: draftText(24),
      email: draftText(254),
      facility_type: z.enum(["FRONT_DOOR", "MAIN_GATE"]).nullable(),
      gate_mode: z.enum(["NEW", "JOIN"]).default("NEW"),
      /** Only the id: the hospital (and its shared pin) is re-resolved from the live list on restore. */
      joined_hospital_id: z.string().max(64).nullable().default(null),
      address: draftText(300),
      linked_chemists: draftLinks,
      /** Optional Clinic Tier (Class A / B / C). */
      category: DoctorCategorySchema.nullable().default(null),
    }),
  },
  addChemistDraft: {
    key: "add_chemist_draft",
    schema: z.strictObject({
      ...territoryDraftShape,
      name: z.string().max(120),
      owner_name: draftText(120),
      customer_status: CustomerStatusSchema.nullable().default(null),
      drug_license_number: draftText(40),
      phone: draftText(24),
      whatsapp_number: draftText(24),
      email: draftText(254),
      address: draftText(300),
      linked_doctors: draftLinks,
      /** Written by builds before tiered links; read and ignored. */
      linked_doctor_id: z.string().max(64).nullable().optional(),
    }),
  },
} as const;

type MetaEntry = (typeof APP_META)[keyof typeof APP_META];
export type MetaValue<E extends MetaEntry> = z.output<E["schema"]>;

/** Returns null when the key is missing or the stored value no longer matches its schema. */
export async function getMeta<E extends MetaEntry>(db: SqlDatabase, entry: E): Promise<MetaValue<E> | null> {
  const row = await db.getFirstAsync<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = ?", [entry.key]);
  if (!row) return null;
  try {
    const parsed = entry.schema.safeParse(JSON.parse(row.value_json));
    return parsed.success ? (parsed.data as MetaValue<E>) : null;
  } catch {
    return null;
  }
}

export async function setMeta<E extends MetaEntry>(
  db: SqlDatabase,
  entry: E,
  value: MetaValue<E>,
  now: Date = new Date(),
): Promise<void> {
  const valid = entry.schema.parse(value);
  await db.runAsync(
    `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [entry.key, JSON.stringify(valid), now.toISOString()],
  );
}

export async function deleteMeta(db: SqlDatabase, entry: MetaEntry): Promise<void> {
  await db.runAsync("DELETE FROM app_meta WHERE key = ?", [entry.key]);
}
