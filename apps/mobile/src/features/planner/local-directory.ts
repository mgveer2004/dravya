import type { SqlDatabase, SqlValue } from "../../storage/sql";
import type { LinkDirectory, LinkDirectoryChemist, LinkDirectoryDoctor } from "./link-candidates";

/** Shown only after every local doctor and chemist table has been read and all of them are empty. */
export const EMPTY_LINK_HINT = "No doctors or chemists are saved on this phone yet. You can still save the reminder without a link.";

type Bucket = { doctors: Map<string, LinkDirectoryDoctor>; chemists: Map<string, LinkDirectoryChemist> };

export type LinkDirectorySources = {
  directoryDoctorsJson?: string | null;
  directoryChemistsJson?: string | null;
  morningPrefetchJson?: readonly (string | null | undefined)[];
  plannerCacheJson?: readonly (string | null | undefined)[];
  trackerStateJson?: readonly (string | null | undefined)[];
};

function emptyBucket(): Bucket {
  return { doctors: new Map(), chemists: new Map() };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseJson(json: string | null | undefined): unknown {
  if (!json) return null;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

function addDoctor(bucket: Bucket, doctor: LinkDirectoryDoctor): void {
  if (bucket.doctors.has(doctor.id)) return;
  bucket.doctors.set(doctor.id, doctor);
}

function addChemist(bucket: Bucket, chemist: LinkDirectoryChemist): void {
  if (bucket.chemists.has(chemist.id)) return;
  bucket.chemists.set(chemist.id, chemist);
}

function doctorFromDirectory(record: Record<string, unknown>): LinkDirectoryDoctor | null {
  const id = text(record.id);
  const fullName = text(record.full_name);
  if (!id || !fullName) return null;
  return { id, full_name: fullName, clinic_name: text(record.clinic_name), status: text(record.status) ?? "ACTIVE" };
}

function chemistFromDirectory(record: Record<string, unknown>): LinkDirectoryChemist | null {
  const id = text(record.id);
  const name = text(record.name);
  if (!id || !name) return null;
  return { id, name, owner_name: text(record.owner_name), status: text(record.status) ?? "ACTIVE" };
}

function addDirectoryPeople(doctorsJson: string | null | undefined, chemistsJson: string | null | undefined, bucket: Bucket): void {
  const doctorRows = arrayOf(parseJson(doctorsJson ?? null)).map(asRecord).filter((row): row is Record<string, unknown> => row !== null);
  const chemistRows = arrayOf(parseJson(chemistsJson ?? null)).map(asRecord).filter((row): row is Record<string, unknown> => row !== null);
  for (const record of doctorRows) {
    const doctor = doctorFromDirectory(record);
    if (doctor) addDoctor(bucket, doctor);
  }
  for (const record of chemistRows) {
    const chemist = chemistFromDirectory(record);
    if (chemist) addChemist(bucket, chemist);
  }
  for (const record of doctorRows) {
    for (const link of arrayOf(record.linked_chemists)) {
      const chemist = asRecord(asRecord(link)?.chemist);
      const id = text(chemist?.id);
      const name = text(chemist?.name);
      if (!id || !name) continue;
      addChemist(bucket, { id, name, owner_name: null, status: "ACTIVE" });
    }
  }
  for (const record of chemistRows) {
    for (const link of arrayOf(record.linked_doctors)) {
      const doctor = asRecord(asRecord(link)?.doctor);
      const id = text(doctor?.id);
      const fullName = text(doctor?.full_name);
      if (!id || !fullName) continue;
      addDoctor(bucket, { id, full_name: fullName, clinic_name: null, status: "ACTIVE" });
    }
  }
}

function addRouteTarget(row: Record<string, unknown>, bucket: Bucket): void {
  const name = text(row.name);
  if (!name) return;
  const place = text(row.clinic_name) ?? text(row.address);
  const doctorId = text(row.doctor_id);
  if (doctorId) {
    addDoctor(bucket, { id: doctorId, full_name: name, clinic_name: place, status: "ACTIVE" });
    return;
  }
  const chemistId = text(row.chemist_id);
  if (!chemistId) return;
  addChemist(bucket, {
    id: chemistId,
    name: place ?? name,
    owner_name: place && place !== name ? name : null,
    status: "ACTIVE",
  });
}

function addMorningPrefetch(json: string | null | undefined, bucket: Bucket): void {
  const root = asRecord(parseJson(json ?? null));
  for (const plan of arrayOf(root?.route_plans)) {
    for (const stop of arrayOf(asRecord(plan)?.stops)) {
      for (const target of arrayOf(asRecord(stop)?.targets)) {
        const row = asRecord(target);
        if (row) addRouteTarget(row, bucket);
      }
    }
  }
}

function addPlannerCache(json: string | null | undefined, bucket: Bucket): void {
  const root = asRecord(parseJson(json ?? null));
  for (const route of arrayOf(root?.routes)) {
    const record = asRecord(route);
    if (!record) continue;
    for (const doctor of arrayOf(record.doctors)) {
      const row = asRecord(doctor);
      const id = text(row?.id);
      const name = text(row?.name);
      if (!id || !name) continue;
      addDoctor(bucket, { id, full_name: name, clinic_name: text(row?.clinicName), status: "ACTIVE" });
    }
    for (const chemist of arrayOf(record.chemists)) {
      const row = asRecord(chemist);
      const id = text(row?.id);
      const name = text(row?.name);
      if (!id || !name) continue;
      const shop = text(row?.shopName);
      addChemist(bucket, {
        id,
        name: shop ?? name,
        owner_name: shop && shop !== name ? name : null,
        status: "ACTIVE",
      });
    }
  }
}

function addTrackerState(json: string | null | undefined, bucket: Bucket): void {
  const root = asRecord(parseJson(json ?? null));
  for (const stop of arrayOf(root?.stops)) {
    for (const entity of arrayOf(asRecord(stop)?.entities)) {
      const row = asRecord(entity);
      if (!row) continue;
      const id = text(row.subjectId);
      const name = text(row.name);
      const kind = text(row.targetType);
      if (!id || !name || !kind) continue;
      const place = text(row.facilityName);
      if (kind === "DOCTOR") {
        addDoctor(bucket, { id, full_name: name, clinic_name: place, status: "ACTIVE" });
      } else if (kind === "CHEMIST") {
        addChemist(bucket, {
          id,
          name: place ?? name,
          owner_name: place && place !== name ? name : null,
          status: "ACTIVE",
        });
      }
    }
  }
}

/** Merges doctors and chemists already stored on the phone. The first copy of an id wins. */
export function collectLinkDirectory(sources: LinkDirectorySources): LinkDirectory {
  const bucket = emptyBucket();
  addDirectoryPeople(sources.directoryDoctorsJson, sources.directoryChemistsJson, bucket);
  for (const json of sources.morningPrefetchJson ?? []) addMorningPrefetch(json, bucket);
  for (const json of sources.plannerCacheJson ?? []) addPlannerCache(json, bucket);
  for (const json of sources.trackerStateJson ?? []) addTrackerState(json, bucket);
  return { doctors: [...bucket.doctors.values()], chemists: [...bucket.chemists.values()] };
}

export function linkDirectoryOrNull(directory: LinkDirectory): LinkDirectory | null {
  return directory.doctors.length === 0 && directory.chemists.length === 0 ? null : directory;
}

async function safeAll(db: SqlDatabase, source: string, params: SqlValue[]): Promise<Record<string, string>[]> {
  try {
    return await db.getAllAsync<Record<string, string>>(source, params);
  } catch {
    return [];
  }
}

/**
 * Doctors and chemists already on this phone:
 * cached_directory_snapshots, cached_morning_prefetch, planner_cache, and tracker_state.
 */
export async function loadLocalLinkDirectory(db: SqlDatabase, userId: string): Promise<LinkDirectory> {
  const [directoryRows, prefetchRows, plannerRows, trackerRows] = await Promise.all([
    safeAll(db, "SELECT entity_type, payload_json FROM cached_directory_snapshots WHERE user_id = ?", [userId]),
    safeAll(db, "SELECT payload_json FROM cached_morning_prefetch WHERE user_id = ?", [userId]),
    safeAll(db, "SELECT payload_json FROM planner_cache WHERE user_id = ?", [userId]),
    safeAll(db, "SELECT state_json AS payload_json FROM tracker_state WHERE user_id = ?", [userId]),
  ]);
  return collectLinkDirectory({
    directoryDoctorsJson: directoryRows.find((row) => row.entity_type === "DOCTORS")?.payload_json ?? null,
    directoryChemistsJson: directoryRows.find((row) => row.entity_type === "CHEMISTS")?.payload_json ?? null,
    morningPrefetchJson: prefetchRows.map((row) => row.payload_json),
    plannerCacheJson: plannerRows.map((row) => row.payload_json),
    trackerStateJson: trackerRows.map((row) => row.payload_json),
  });
}
