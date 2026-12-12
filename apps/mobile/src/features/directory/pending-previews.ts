import { parseEntityRow, type EntityOutboxRow } from "../../storage/entity-outbox";
import type { DirectoryChemist, DirectoryDoctor, LocalSync } from "./models";
import { describeCreateError } from "./submit-errors";
import { ApiError } from "../../api/errors";

/**
 * Local Directory rows for Add Doctor / Add Chemist submissions still in the encrypted outbox, so an offline submit
 * shows up in the MR's list immediately (`Pending Sync`), and a refused one stays visible with its reason. Previews are
 * never routable and never offered as link partners (they have no server id yet).
 */

export type EntityPreviews = { doctors: DirectoryDoctor[]; chemists: DirectoryChemist[] };

function localSyncOf(row: EntityOutboxRow): LocalSync {
  if (row.sync_status !== "FAILED") return { state: "PENDING_SYNC", reason: null };
  const code = row.last_error ?? "UNKNOWN";
  return { state: "SYNC_FAILED", reason: code === "VALIDATION_FAILED" ? "This entry is no longer valid. Please add it again." : describeCreateError(new ApiError(400, code)) };
}

export function previewsFromRows(rows: readonly EntityOutboxRow[]): EntityPreviews {
  const doctors: DirectoryDoctor[] = [];
  const chemists: DirectoryChemist[] = [];
  for (const row of rows) {
    let entity;
    try {
      entity = parseEntityRow(row);
    } catch {
      continue;
    }
    const { preview } = entity;
    const place = {
      microAreaId: entity.request.micro_area_id,
      microAreaName: preview.micro_area_name,
      areaId: preview.area_id,
      areaCode: preview.area_code,
      areaName: preview.area_name,
      latitude: preview.latitude,
      longitude: preview.longitude,
      pinAccuracyMeters: entity.request.pin_accuracy_meters ?? 0,
      address: entity.request.address ?? null,
      phone: entity.request.phone ?? null,
      whatsappNumber: entity.request.whatsapp_number ?? null,
      email: entity.request.email ?? null,
      visitsThisMonth: 0,
      totalCareerVisits: 0,
      lastVisitedAt: null,
    };
    const common = {
      id: row.client_uuid,
      code: null,
      status: "PENDING_APPROVAL",
      isPending: true,
      localSync: localSyncOf(row),
      totalVisitCount: 0,
      pendingLinks: [],
    };
    if (entity.kind === "doctor") {
      const request = entity.request;
      doctors.push({
        ...place,
        ...common,
        kind: "doctor",
        name: request.full_name,
        specialty: request.specialty ?? null,
        qualification: request.qualification ?? null,
        gender: request.gender ?? null,
        opdWindow: request.opd_window ?? null,
        medicalRegNumber: request.medical_reg_number ?? null,
        category: request.category ?? null,
        facilityType: request.facility_type,
        facilityName: request.clinic_name ?? null,
        isDispensing: request.is_dispensing === true,
        sharedFacilityId: request.existing_facility_id ?? null,
        linkedChemists: [],
      });
    } else {
      const request = entity.request;
      chemists.push({
        ...place,
        ...common,
        kind: "chemist",
        name: request.name,
        ownerName: request.owner_name ?? null,
        drugLicenseNumber: request.drug_license_number ?? null,
        customerStatus: request.customer_status ?? "NEW",
        linkedDoctorId: null,
        linkedDoctorName: null,
        linkedDoctors: [],
      });
    }
  }
  return { doctors, chemists };
}

/**
 * Server rows first, then previews the server does not hold yet. A preview whose create already landed (response lost
 * in transit, row not yet marked SYNCED) is matched by client_uuid and dropped, so nothing shows twice.
 */
export function mergeWithPreviews<T extends { id: string }>(server: readonly T[], serverClientUuids: ReadonlySet<string>, previews: readonly T[]): T[] {
  return [...server, ...previews.filter((preview) => !serverClientUuids.has(preview.id))];
}
