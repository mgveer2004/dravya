export type SpecialtyPitch = { specialty: string; title: string; points: string[] };

/** Keeps only strings. A malformed catalog cell is dropped instead of failing the whole response. */
export function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

/** `{ specialty, title, points }` objects. Incomplete pitches are skipped. */
export function readSpecialtyPitches(value: unknown): SpecialtyPitch[] {
  if (!Array.isArray(value)) return [];
  const pitches: SpecialtyPitch[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.specialty !== "string" || typeof row.title !== "string") continue;
    pitches.push({ specialty: row.specialty, title: row.title, points: readStringList(row.points) });
  }
  return pitches;
}

export function readDisplayOrder(value: unknown): number {
  const order = typeof value === "number" ? value : Number(value);
  return Number.isInteger(order) && order >= 0 ? order : 100;
}
