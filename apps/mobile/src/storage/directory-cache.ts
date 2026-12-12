import { z } from "zod";
import { ChemistDtoSchema, DoctorDtoSchema, type ChemistDto, type DoctorDto } from "../api/directory-models";
import type { SqlDatabase } from "./sql";

/**
 * Last good RLS-scoped GET /api/doctors + GET /api/chemists for one user, in the encrypted SQLCipher database. A
 * rebuildable mirror (overwritten on every successful fetch): it lets Add Doctor / Add Chemist warn about nearby
 * duplicates and offer link partners with zero signal. Validated again on read; a stale shape reads as empty.
 */

export type DirectorySnapshot = { doctors: DoctorDto[]; chemists: ChemistDto[]; fetchedAt: string };

const DoctorListSchema = z.array(DoctorDtoSchema);
const ChemistListSchema = z.array(ChemistDtoSchema);

export async function saveDirectorySnapshot(
  db: SqlDatabase,
  userId: string,
  lists: { doctors: readonly DoctorDto[]; chemists: readonly ChemistDto[] },
  now: Date = new Date(),
): Promise<void> {
  const fetchedAt = now.toISOString();
  const upsert = `INSERT INTO cached_directory_snapshots (user_id, entity_type, fetched_at, payload_json) VALUES (?, ?, ?, ?)
                  ON CONFLICT (user_id, entity_type) DO UPDATE SET fetched_at = excluded.fetched_at, payload_json = excluded.payload_json`;
  await db.runAsync(upsert, [userId, "DOCTORS", fetchedAt, JSON.stringify(lists.doctors)]);
  await db.runAsync(upsert, [userId, "CHEMISTS", fetchedAt, JSON.stringify(lists.chemists)]);
}

function parseList<T>(schema: z.ZodType<T[]>, json: string | undefined): T[] | null {
  if (json === undefined) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Null when nothing was cached yet for this user (or the cached shape no longer validates). */
export async function loadDirectorySnapshot(db: SqlDatabase, userId: string): Promise<DirectorySnapshot | null> {
  const rows = await db.getAllAsync<{ entity_type: string; fetched_at: string; payload_json: string }>(
    "SELECT entity_type, fetched_at, payload_json FROM cached_directory_snapshots WHERE user_id = ?",
    [userId],
  );
  const doctorsRow = rows.find((row) => row.entity_type === "DOCTORS");
  const chemistsRow = rows.find((row) => row.entity_type === "CHEMISTS");
  const doctors = parseList(DoctorListSchema, doctorsRow?.payload_json);
  const chemists = parseList(ChemistListSchema, chemistsRow?.payload_json);
  if (doctors === null || chemists === null) return null;
  const fetchedAt = [doctorsRow!.fetched_at, chemistsRow!.fetched_at].sort()[0]!;
  return { doctors, chemists, fetchedAt };
}
