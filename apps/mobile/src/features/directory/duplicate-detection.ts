import { geoDistanceMeters, NEARBY_DUPLICATE_WARNING_METERS, type GeoPoint } from "@dravya/shared";
import { isDirectoryVisible, type DirectoryChemist, type DirectoryDoctor } from "./models";

/**
 * Non-blocking "possible duplicate" warning for Add Doctor / Add Chemist. Same scope as the server's
 * nearest_duplicate_distance_m (same Micro-Area): any visible entity within 100 m of the pin, or with a similar
 * name. It never blocks submit; the ASM sees the server-measured distance in the approval queue.
 */

export const MAX_DUPLICATE_HITS = 5;

export type DuplicateHit = {
  id: string;
  name: string;
  /** Clinic / hospital name (doctor) or owner name (chemist). */
  detail: string | null;
  distanceMeters: number | null;
  reason: "NEARBY" | "SIMILAR_NAME";
};

const HONORIFIC = /^(dr|doctor|prof)\b\.?\s*/;

/** Lower-case letters and digits only, honorific dropped: "Dr. Anita  Rao" -> "anita rao". */
export function normalizeEntityName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(HONORIFIC, "")
    .replace(/\s+/g, " ")
    .trim();
}

const tokenKey = (normalized: string) => normalized.split(" ").sort().join(" ");

/** Equal, same words in another order, or one (5+ chars) containing the other. */
export function isSimilarName(a: string, b: string): boolean {
  const x = normalizeEntityName(a);
  const y = normalizeEntityName(b);
  if (x === "" || y === "") return false;
  if (x === y || tokenKey(x) === tokenKey(y)) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 5 && long.includes(short);
}

/** `names[i]` is compared only with `typedNames[i]` (person with person, clinic with clinic). */
type Candidate = { id: string; name: string; detail: string | null; latitude: number; longitude: number; names: (string | null)[] };

function collect(
  candidates: readonly Candidate[],
  point: GeoPoint | null,
  typedNames: readonly string[],
  skipNearby: (id: string) => boolean,
): DuplicateHit[] {
  const hits: DuplicateHit[] = [];
  for (const candidate of candidates) {
    const distance = point ? geoDistanceMeters(point, candidate) : null;
    const near = distance !== null && distance <= NEARBY_DUPLICATE_WARNING_METERS && !skipNearby(candidate.id);
    const similar = typedNames.some((typed, index) => {
      const existing = candidate.names[index];
      return existing != null && isSimilarName(typed, existing);
    });
    if (!near && !similar) continue;
    hits.push({
      id: candidate.id,
      name: candidate.name,
      detail: candidate.detail,
      distanceMeters: distance === null ? null : Math.round(distance),
      reason: near ? "NEARBY" : "SIMILAR_NAME",
    });
  }
  return hits
    .sort((a, b) => (a.distanceMeters ?? Number.POSITIVE_INFINITY) - (b.distanceMeters ?? Number.POSITIVE_INFINITY) || a.name.localeCompare(b.name))
    .slice(0, MAX_DUPLICATE_HITS);
}

export function findDoctorDuplicates(
  doctors: readonly DirectoryDoctor[],
  input: {
    microAreaId: string | null;
    point: GeoPoint | null;
    fullName: string;
    clinicName: string;
    /** A joined Main Gate hospital: its own doctors sit on the shared pin by design, so only their names are compared. */
    joinedFacilityId?: string | null;
  },
): DuplicateHit[] {
  if (input.microAreaId === null) return [];
  const joined = input.joinedFacilityId ?? null;
  const pool = doctors.filter((doctor) => doctor.microAreaId === input.microAreaId && isDirectoryVisible(doctor.status));
  const candidates = pool.map((doctor) => ({
    id: doctor.id,
    name: doctor.name,
    detail: doctor.facilityName,
    latitude: doctor.latitude,
    longitude: doctor.longitude,
    // Doctors of a joined hospital legitimately share its name, so only the person's name is compared there.
    names: [doctor.name, joined !== null && (doctor.id === joined || doctor.sharedFacilityId === joined) ? null : doctor.facilityName],
  }));
  const onJoinedCampus = (id: string) => {
    if (joined === null) return false;
    const doctor = pool.find((candidate) => candidate.id === id);
    return doctor !== undefined && (doctor.id === joined || doctor.sharedFacilityId === joined);
  };
  return collect(candidates, input.point, [input.fullName, input.clinicName], onJoinedCampus);
}

export function findChemistDuplicates(
  chemists: readonly DirectoryChemist[],
  input: { microAreaId: string | null; point: GeoPoint | null; shopName: string },
): DuplicateHit[] {
  if (input.microAreaId === null) return [];
  const candidates = chemists
    .filter((chemist) => chemist.microAreaId === input.microAreaId && isDirectoryVisible(chemist.status))
    .map((chemist) => ({
      id: chemist.id,
      name: chemist.name,
      detail: chemist.ownerName,
      latitude: chemist.latitude,
      longitude: chemist.longitude,
      names: [chemist.name],
    }));
  return collect(candidates, input.point, [input.shopName], () => false);
}

/** `Rao Heart Clinic · 35m away` / `Similar name in this Micro-Area`. */
export function duplicateHitLine(hit: DuplicateHit): string {
  const where = hit.distanceMeters === null ? "Similar name in this Micro-Area" : hit.reason === "NEARBY" ? `${hit.distanceMeters}m away` : `Similar name · ${hit.distanceMeters}m away`;
  return [hit.detail, where].filter((part): part is string => part !== null && part.trim() !== "").join(" · ");
}
