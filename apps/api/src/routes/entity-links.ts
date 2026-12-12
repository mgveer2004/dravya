import {
  geoDistanceMeters,
  MAX_CHEMIST_LINK_DISTANCE_METERS,
  type ChemistLinkTier,
  type GeoPoint,
  type LinkedChemist,
  type LinkedDoctor,
} from "@dravya/shared";
import { isPgError, type DbClient } from "../db/types.ts";
import { HttpError } from "../http/errors.ts";
import { translateDbError } from "./territory-common.ts";

/** PRIMARY -> SECONDARY -> TERRITORY. `column` is always a constant column reference, never request input. */
export const LINK_TIER_ORDER_SQL = (column: string) =>
  `CASE ${column} WHEN 'PRIMARY' THEN 1 WHEN 'SECONDARY' THEN 2 WHEN 'TERRITORY' THEN 3 ELSE 4 END`;

/* -------------------------------------------------------------------------- */
/* DTO projections                                                            */
/* -------------------------------------------------------------------------- */

/** `doctor.linked_chemists`: every non-rejected link the caller may see, PRIMARY first, then nearest. */
export const linkedChemistsSelect = (doctorRef: string) => `COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'link_id', lnk.id, 'link_tier', lnk.link_tier, 'distance_meters', lnk.distance_meters, 'status', lnk.status,
             'chemist', jsonb_build_object('id', lch.id, 'code', lch.code, 'name', lch.name))
           ORDER BY ${LINK_TIER_ORDER_SQL("lnk.link_tier")}, lnk.distance_meters, lnk.created_at, lnk.id)
    FROM public.doctor_chemist_links AS lnk
    JOIN public.chemists AS lch ON lch.id = lnk.chemist_id
    WHERE lnk.doctor_id = ${doctorRef} AND lnk.status <> 'REJECTED' AND lch.status::text <> 'REJECTED'
  ), '[]'::jsonb) AS linked_chemists`;

/** `chemist.linked_doctors`: same ordering, from the chemist's side. */
export const linkedDoctorsSelect = (chemistRef: string) => `COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'link_id', lnk.id, 'link_tier', lnk.link_tier, 'distance_meters', lnk.distance_meters, 'status', lnk.status,
             'doctor', jsonb_build_object('id', ldr.id, 'code', ldr.code, 'full_name', ldr.full_name))
           ORDER BY ${LINK_TIER_ORDER_SQL("lnk.link_tier")}, lnk.distance_meters, lnk.created_at, lnk.id)
    FROM public.doctor_chemist_links AS lnk
    JOIN public.doctors AS ldr ON ldr.id = lnk.doctor_id
    WHERE lnk.chemist_id = ${chemistRef} AND lnk.status <> 'REJECTED' AND ldr.status::text <> 'REJECTED'
  ), '[]'::jsonb) AS linked_doctors`;

const roundMeters = (value: unknown) => Math.round(Number(value) * 10) / 10;

export const linkedChemistsOf = (row: { linked_chemists: unknown }): LinkedChemist[] =>
  (Array.isArray(row.linked_chemists) ? (row.linked_chemists as LinkedChemist[]) : []).map((link) => ({
    ...link,
    distance_meters: roundMeters(link.distance_meters),
  }));

export const linkedDoctorsOf = (row: { linked_doctors: unknown }): LinkedDoctor[] =>
  (Array.isArray(row.linked_doctors) ? (row.linked_doctors as LinkedDoctor[]) : []).map((link) => ({
    ...link,
    distance_meters: roundMeters(link.distance_meters),
  }));

/* -------------------------------------------------------------------------- */
/* Link parties                                                               */
/* -------------------------------------------------------------------------- */

export type LinkParty = {
  id: string;
  status: string;
  area_id: string | null;
  in_scope: boolean;
  latitude: number | null;
  longitude: number | null;
  is_dispensing: boolean;
  has_active_primary: boolean;
};

/** Doctors the caller can see (RLS), with what link validation needs. */
export async function loadDoctorParties(client: DbClient, ids: readonly string[]): Promise<Map<string, LinkParty>> {
  if (ids.length === 0) return new Map();
  const { rows } = await client.query<LinkParty>(
    `SELECT d.id, d.status::text AS status, m.area_id,
            (d.micro_area_id IN (SELECT app.my_micro_area_ids())) AS in_scope,
            d.latitude, d.longitude, d.is_dispensing,
            EXISTS (SELECT 1 FROM public.doctor_chemist_links AS p
                    WHERE p.doctor_id = d.id AND p.link_tier = 'PRIMARY' AND p.status = 'ACTIVE') AS has_active_primary
     FROM public.doctors AS d
     LEFT JOIN public.micro_areas AS m ON m.id = d.micro_area_id
     WHERE d.id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

/** Chemists the caller can see (RLS). */
export async function loadChemistParties(client: DbClient, ids: readonly string[]): Promise<Map<string, LinkParty>> {
  if (ids.length === 0) return new Map();
  const { rows } = await client.query<LinkParty>(
    `SELECT c.id, c.status::text AS status, m.area_id,
            (c.micro_area_id IN (SELECT app.my_micro_area_ids())) AS in_scope,
            c.latitude, c.longitude, false AS is_dispensing, false AS has_active_primary
     FROM public.chemists AS c
     LEFT JOIN public.micro_areas AS m ON m.id = c.micro_area_id
     WHERE c.id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

export type PlannedLink = { partnerId: string; tier: ChemistLinkTier };

/**
 * Validates the initial links filed with a new entity against the already-ACTIVE partners:
 *   - partner visible, ACTIVE, inside the caller's Micro-Areas and in the new entity's Area;
 *   - partner doctor not dispensing, and not already holding an ACTIVE PRIMARY when PRIMARY is asked for;
 *   - <= 200 m between the two pins for every tier.
 * The database re-measures every link (doctor_chemist_links_prepare + distance CHECK); this gives precise codes.
 */
export function assertInitialLinks(options: {
  side: "chemist" | "doctor";
  links: readonly PlannedLink[];
  partners: Map<string, LinkParty>;
  pin: GeoPoint;
  areaId: string;
}): void {
  const { side, links, partners, pin, areaId } = options;
  const path = side === "chemist" ? "linked_chemists" : "linked_doctors";
  links.forEach((link, index) => {
    const partner = partners.get(link.partnerId);
    const at = `${path}.${index}`;
    if (!partner || partner.status === "REJECTED") {
      throw new HttpError(404, side === "chemist" ? "LINKED_CHEMIST_NOT_FOUND" : "LINKED_DOCTOR_NOT_FOUND", [{ path: at, message: "Not found" }]);
    }
    if (partner.status !== "ACTIVE") throw new HttpError(409, "LINK_TARGET_NOT_ACTIVE", [{ path: at, message: "Only approved entities can be linked" }]);
    if (!partner.in_scope || partner.area_id !== areaId) {
      throw new HttpError(400, "LINK_AREA_MISMATCH", [{ path: at, message: "Links stay inside your assigned Area" }]);
    }
    if (partner.is_dispensing) {
      throw new HttpError(400, "DISPENSING_DOCTOR_HAS_NO_CHEMISTS", [{ path: at, message: "A dispensing doctor has no linked chemists" }]);
    }
    if (link.tier === "PRIMARY" && partner.has_active_primary) {
      throw new HttpError(409, "PRIMARY_CHEMIST_ALREADY_SET", [{ path: at, message: "This doctor already has a Primary chemist" }]);
    }
    assertLinkDistance(pin, partner, at);
  });
}

export function assertLinkDistance(a: GeoPoint, b: { latitude: number | null; longitude: number | null }, at: string): number {
  if (b.latitude === null || b.longitude === null) throw new HttpError(409, "LINK_PIN_MISSING", [{ path: at, message: "Partner has no pin" }]);
  const distance = geoDistanceMeters(a, { latitude: b.latitude, longitude: b.longitude });
  if (distance > MAX_CHEMIST_LINK_DISTANCE_METERS) {
    throw new HttpError(400, "LINK_OUT_OF_RANGE", [
      { path: at, message: `${Math.round(distance)} m apart (max ${MAX_CHEMIST_LINK_DISTANCE_METERS} m for every tier)` },
    ]);
  }
  return distance;
}

/** Files PENDING_APPROVAL links for a just-created entity; they activate when both parties are ACTIVE. */
export async function insertPendingLinks(
  client: DbClient,
  rows: ReadonlyArray<{ doctorId: string; chemistId: string; tier: ChemistLinkTier }>,
  requestedBy: string,
): Promise<void> {
  if (rows.length === 0) return;
  await client.query(
    `INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, status, requested_by)
     SELECT x.doctor_id, x.chemist_id, x.link_tier, 'PENDING_APPROVAL', $4
     FROM unnest($1::uuid[], $2::uuid[], $3::text[]) AS x(doctor_id, chemist_id, link_tier)`,
    [rows.map((r) => r.doctorId), rows.map((r) => r.chemistId), rows.map((r) => r.tier), requestedBy],
  );
}

/* -------------------------------------------------------------------------- */
/* Database error translation                                                 */
/* -------------------------------------------------------------------------- */

/** Raised by the 0014 triggers (SQLSTATE 23514 / 23503 with a stable message) or named constraints. */
const LINK_DB_ERRORS: Readonly<Record<string, HttpError>> = {
  PIN_OUTSIDE_FINETUNE_RADIUS: new HttpError(400, "PIN_OUTSIDE_FINETUNE_RADIUS"),
  MAIN_GATE_FACILITY_INVALID: new HttpError(409, "FACILITY_NOT_JOINABLE"),
  MAIN_GATE_JOIN_HAS_NO_PIN: new HttpError(400, "VALIDATION_ERROR"),
  DISPENSING_DOCTOR_HAS_NO_CHEMISTS: new HttpError(400, "DISPENSING_DOCTOR_HAS_NO_CHEMISTS"),
  LINK_AREA_MISMATCH: new HttpError(400, "LINK_AREA_MISMATCH"),
  LINK_PARTY_NOT_FOUND: new HttpError(404, "LINK_PARTY_NOT_FOUND"),
  doctor_chemist_links_distance_range: new HttpError(400, "LINK_OUT_OF_RANGE"),
  doctor_chemist_links_one_open_per_pair: new HttpError(409, "ALREADY_LINKED"),
  doctor_chemist_links_one_active_primary: new HttpError(409, "PRIMARY_CHEMIST_ALREADY_SET"),
  doctors_gps_accuracy_gate: new HttpError(400, "VALIDATION_ERROR"),
  chemists_gps_accuracy_gate: new HttpError(400, "VALIDATION_ERROR"),
};

export function translateEntityDbError(err: unknown, map: Readonly<Record<string, HttpError>> = {}): unknown {
  if (isPgError(err) && (err.code === "23514" || err.code === "23503")) {
    const byMessage = err.message ? LINK_DB_ERRORS[err.message] : undefined;
    if (byMessage) return byMessage;
  }
  return translateDbError(err, { ...LINK_DB_ERRORS, ...map });
}

/** The unique client_uuid index tripped: either a concurrent replay of our own submission or a foreign uuid. */
export const isClientUuidConflict = (err: unknown, constraint: "doctors_client_uuid_key" | "chemists_client_uuid_key") =>
  isPgError(err, "23505") && err.constraint === constraint;
