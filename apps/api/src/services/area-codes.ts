import { HttpError } from "../http/errors.ts";
import type { DbClient } from "../db/types.ts";

const strip = (value: string) => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

/** "Jaya-Nagar " and "jayanagar" are the same base name. */
export const normalizeAreaName = (name: string) => strip(name).toLowerCase().replace(/[^a-z0-9]/g, "");

/** First three letters of the name (BLR-JAY-01); null when the name has fewer than three Latin letters. */
export function deriveAreaPrefix(name: string): string | null {
  const letters = strip(name).toUpperCase().replace(/[^A-Z]/g, "");
  return letters.length >= 3 ? letters.slice(0, 3) : null;
}

export const formatAreaCode = (cityCode: string, prefix: string, sequence: number, suffix?: string | null) =>
  `${cityCode}-${prefix}-${String(sequence).padStart(2, "0")}${suffix ?? ""}`;

const AREA_CODE = /^([A-Z]{2,4})-([A-Z]{2,4})-([0-9]{2})([A-Z])?$/;

export function parseAreaCode(code: string) {
  const match = AREA_CODE.exec(code);
  if (!match) throw new Error(`Malformed area code ${code}`);
  return { cityCode: match[1]!, prefix: match[2]!, sequence: Number(match[3]), suffix: match[4] ?? null };
}

export type ResolvedAreaCode = { code: string; prefix: string; sequence: number };

/**
 * Next free code for a new master Area (or a split's new Area when the ASM supplies a short code).
 * A prefix already used in the Region by an Area with a DIFFERENT base name is never shared silently:
 * Jayanagar and Jayamahal would both be BLR-JAY-xx and be indistinguishable on a code list. The caller
 * must pick a distinct short code. Only a repeat of the same base name increments (01, 02, ...).
 * Callers hold lockKey(`area-code:${cityId}`) so two concurrent creates cannot take the same number.
 */
export async function resolveNewAreaCode(
  client: DbClient,
  input: { cityId: string; cityCode: string; name: string; shortCode?: string | undefined },
): Promise<ResolvedAreaCode> {
  const prefix = input.shortCode ?? deriveAreaPrefix(input.name);
  if (!prefix) throw new HttpError(400, "AREA_SHORT_CODE_REQUIRED");

  const { rows } = await client.query<{ id: string; name: string; code: string; sequence_number: number }>(
    // The directory function sees the whole Region even when the caller's RLS shows only their own Zones.
    "SELECT id, name, code, sequence_number FROM app.region_area_directory($1) WHERE area_code = $2 ORDER BY code",
    [input.cityId, prefix],
  );

  if (rows.length === 0) return { code: formatAreaCode(input.cityCode, prefix, 1), prefix, sequence: 1 };

  const wanted = normalizeAreaName(input.name);
  if (!rows.some((row) => normalizeAreaName(row.name) === wanted)) {
    const holder = rows[0]!;
    throw new HttpError(409, "AREA_CODE_PREFIX_TAKEN", {
      prefix,
      conflicting_area: { id: holder.id, code: holder.code, name: holder.name },
    });
  }

  const sequence = Math.max(...rows.map((row) => row.sequence_number)) + 1;
  if (sequence > 99) throw new HttpError(409, "AREA_SEQUENCE_EXHAUSTED", { prefix });
  return { code: formatAreaCode(input.cityCode, prefix, sequence), prefix, sequence };
}
