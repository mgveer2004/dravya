import { MeBootstrapResponseSchema, SafeUserSchema } from "@dravya/shared";
import { z } from "zod";
import type { SqlDatabase } from "./sql";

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
  /** Employee DPDP shift-location notice acknowledgement (see src/session/dpdp-notice.ts). */
  dpdpNoticeAcceptance: {
    key: "dpdp_notice_acceptance",
    schema: z.strictObject({
      user_id: z.uuid(),
      notice_version: z.string().min(1).max(32),
      accepted_at: z.iso.datetime({ offset: true }),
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
