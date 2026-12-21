import { linkTierRank, type ChemistLinkTier, type CustomerStatus, type DoctorCategory, type FacilityType } from "@dravya/shared";
import type { ChemistDto, DoctorDto, LinkedChemistDto, LinkedDoctorDto } from "../../api/directory-models";

/** Statuses an MR can see and act on in the Directory. REJECTED and INACTIVE rows are hidden (never routable). */
const VISIBLE_STATUSES = new Set(["ACTIVE", "PENDING_APPROVAL", "PIN_REDROP_REQUIRED"]);
/** Submitted by the MR and still waiting on the ASM (or on the MR re-dropping the pin): not routable yet. */
const PENDING_STATUSES = new Set(["PENDING_APPROVAL", "PIN_REDROP_REQUIRED"]);

export const isDirectoryVisible = (status: string): boolean => VISIBLE_STATUSES.has(status);
export const isPendingStatus = (status: string): boolean => PENDING_STATUSES.has(status);

/** A Doctor <-> Chemist link waiting for ASM approval; `partnerId` / `partnerName` are the other side. */
export type PendingLink = { id: string; partnerId: string; partnerName: string };

/**
 * A row that exists only in this phone's encrypted outbox: `PENDING_SYNC` until POST /api/doctors|chemists accepts
 * it, `SYNC_FAILED` (with the server's reason) when it was refused. Server rows carry null.
 */
export type LocalSync = { state: "PENDING_SYNC" | "SYNC_FAILED"; reason: string | null };

/** Who submitted a server row (`role` is the submitting role: MR, ASM, ...). */
export type Submitter = { id: string; fullName: string; employeeCode: string | null; role: string };

/** Approval facts only manager screens read; absent on local outbox previews and older API payloads. */
type ApprovalFacts = { submittedBy?: Submitter | null; rejectionReason?: string | null };

const approvalFactsOf = (dto: Pick<DoctorDto, "submitted_by" | "rejection_reason">): ApprovalFacts => ({
  submittedBy: dto.submitted_by
    ? { id: dto.submitted_by.id, fullName: dto.submitted_by.full_name, employeeCode: dto.submitted_by.employee_code, role: dto.submitted_by.role }
    : null,
  rejectionReason: dto.rejection_reason ?? null,
});

/** One tiered doctor_chemist_links row (ACTIVE, or PENDING_APPROVAL with its new entity), seen from one side. */
export type TieredLink = {
  linkId: string;
  partnerId: string;
  partnerName: string;
  partnerCode: string | null;
  tier: ChemistLinkTier;
  distanceMeters: number;
  status: "ACTIVE" | "PENDING_APPROVAL";
};

const byTierThenDistance = (a: TieredLink, b: TieredLink) => linkTierRank(a.tier) - linkTierRank(b.tier) || a.distanceMeters - b.distanceMeters;

/** REJECTED links never reach the app; the API already sorts PRIMARY -> SECONDARY -> TERRITORY, re-sorted defensively. */
function toTieredLinks<T extends LinkedChemistDto | LinkedDoctorDto>(links: readonly T[], partnerOf: (link: T) => { id: string; code: string | null; name: string }): TieredLink[] {
  return links
    .filter((link) => link.status !== "REJECTED")
    .map((link) => {
      const partner = partnerOf(link);
      return {
        linkId: link.link_id,
        partnerId: partner.id,
        partnerName: partner.name,
        partnerCode: partner.code,
        tier: link.link_tier,
        distanceMeters: link.distance_meters,
        status: link.status as TieredLink["status"],
      };
    })
    .sort(byTierThenDistance);
}

type Place = {
  microAreaId: string;
  microAreaName: string | null;
  areaId: string | null;
  /** Area code, e.g. DEV-TST-01. The Micro-Area itself has no code, so cards show `Micro-Area · Area code`. */
  areaCode: string | null;
  areaName: string | null;
  latitude: number;
  longitude: number;
  pinAccuracyMeters: number;
  address: string | null;
  phone: string | null;
  whatsappNumber: string | null;
  email: string | null;
  /** Completed visits in the current IST calendar month / all time (real SQL counts from the API). */
  visitsThisMonth: number;
  totalCareerVisits: number;
  /** ISO timestamp of the latest completed visit; null = never visited (or a local pending row). */
  lastVisitedAt: string | null;
};

export type DirectoryDoctor = Place & ApprovalFacts & {
  kind: "doctor";
  id: string;
  code: string | null;
  name: string;
  specialty: string | null;
  /** Enum values (DOCTOR_QUALIFICATIONS / DOCTOR_GENDERS / OPD_WINDOWS) kept as text: older rows may hold anything. */
  qualification: string | null;
  gender: string | null;
  opdWindow: string | null;
  medicalRegNumber: string | null;
  category: DoctorCategory | null;
  facilityType: FacilityType;
  /** Clinic / hospital name (the shared Main Gate facility name). */
  facilityName: string | null;
  /** Rule 2A: dispenses from the clinic, so zero linked chemists. */
  isDispensing: boolean;
  /** The pin-owning gate doctor when this doctor joined an existing Main Gate hospital. */
  sharedFacilityId: string | null;
  status: string;
  isPending: boolean;
  localSync: LocalSync | null;
  totalVisitCount: number;
  /** Tiered chemist links, PRIMARY first. */
  linkedChemists: TieredLink[];
  /** Chemists this doctor has asked to link and the ASM has not decided yet. */
  pendingLinks: PendingLink[];
};

export type DirectoryChemist = Place & ApprovalFacts & {
  kind: "chemist";
  id: string;
  code: string | null;
  name: string;
  ownerName: string | null;
  drugLicenseNumber: string | null;
  customerStatus: CustomerStatus;
  /** Legacy single-doctor mirror (trigger-maintained from the tiered links). */
  linkedDoctorId: string | null;
  linkedDoctorName: string | null;
  /** Tiered doctor links (a chemist may serve many doctors), PRIMARY first. */
  linkedDoctors: TieredLink[];
  status: string;
  isPending: boolean;
  localSync: LocalSync | null;
  totalVisitCount: number;
  /** Doctors this chemist has asked to link to and the ASM has not decided yet. */
  pendingLinks: PendingLink[];
};

type TerritoryDto = DoctorDto["territory"];

const placeOf = (
  territory: TerritoryDto,
  fields: {
    latitude: number;
    longitude: number;
    pin_accuracy_meters: number;
    address: string | null;
    phone: string | null;
    whatsapp_number: string | null;
    email: string | null;
    visits_this_month: number;
    total_career_visits: number;
    last_visited_at: string | null;
  },
): Place => ({
  microAreaId: territory.micro_area.id,
  microAreaName: territory.micro_area.name,
  areaId: territory.area?.id ?? null,
  areaCode: territory.area?.code ?? null,
  areaName: territory.area?.name ?? null,
  latitude: fields.latitude,
  longitude: fields.longitude,
  pinAccuracyMeters: fields.pin_accuracy_meters,
  address: fields.address,
  phone: fields.phone,
  whatsappNumber: fields.whatsapp_number,
  email: fields.email,
  visitsThisMonth: fields.visits_this_month,
  totalCareerVisits: fields.total_career_visits,
  lastVisitedAt: fields.last_visited_at,
});

export function toDirectoryDoctor(dto: DoctorDto): DirectoryDoctor {
  return {
    ...placeOf(dto.territory, dto),
    kind: "doctor",
    id: dto.id,
    code: dto.code,
    name: dto.full_name,
    specialty: dto.specialty,
    qualification: dto.qualification,
    gender: dto.gender,
    opdWindow: dto.opd_window,
    medicalRegNumber: dto.medical_reg_number,
    category: dto.category,
    facilityType: dto.facility_type,
    facilityName: dto.clinic_name,
    isDispensing: dto.is_dispensing,
    sharedFacilityId: dto.shared_facility_id,
    status: dto.status,
    ...approvalFactsOf(dto),
    isPending: isPendingStatus(dto.status),
    localSync: null,
    totalVisitCount: dto.total_visit_count,
    linkedChemists: toTieredLinks(dto.linked_chemists, (link) => link.chemist),
    pendingLinks: dto.pending_link_requests.map((link) => ({ id: link.id, partnerId: link.chemist.id, partnerName: link.chemist.name })),
  };
}

export function toDirectoryChemist(dto: ChemistDto): DirectoryChemist {
  return {
    ...placeOf(dto.territory, dto),
    kind: "chemist",
    id: dto.id,
    code: dto.code,
    name: dto.name,
    ownerName: dto.owner_name,
    drugLicenseNumber: dto.drug_license_number,
    customerStatus: dto.customer_status,
    linkedDoctorId: dto.linked_doctor?.id ?? null,
    linkedDoctorName: dto.linked_doctor?.full_name ?? null,
    linkedDoctors: toTieredLinks(dto.linked_doctors, (link) => ({ id: link.doctor.id, code: link.doctor.code, name: link.doctor.full_name })),
    status: dto.status,
    ...approvalFactsOf(dto),
    isPending: isPendingStatus(dto.status),
    localSync: null,
    totalVisitCount: dto.total_visit_count,
    pendingLinks: dto.pending_link_requests.map((link) => ({ id: link.id, partnerId: link.doctor.id, partnerName: link.doctor.name })),
  };
}

/** `Dev 4th Block · DEV-TST-01` (either half may be missing). */
export function formatPlace(place: Pick<Place, "microAreaName" | "areaCode">): string {
  return [place.microAreaName, place.areaCode].filter((part): part is string => part !== null && part !== "").join(" · ");
}

/** Card place line: the Micro-Area name only (the active Area is already shown in the Directory header). */
export const microAreaLabel = (place: Pick<Place, "microAreaName" | "areaCode">): string => place.microAreaName ?? place.areaCode ?? "";

export const FACILITY_LABEL: Record<FacilityType, string> = { FRONT_DOOR: "Front Door", MAIN_GATE: "Main Gate" };
export const CHEMIST_STATUS_LABEL: Record<CustomerStatus, string> = { NEW: "New", EXISTING: "Existing" };
export const CLINIC_TIER_LABEL: Record<DoctorCategory, string> = { A: "Class A", B: "Class B", C: "Class C" };
/** Chip / menu / profile label: `Class A · Core`. */
export const CLINIC_TIER_FULL_LABEL: Record<DoctorCategory, string> = { A: "Class A · Core", B: "Class B · Medium", C: "Class C · Standard" };

export const LINK_TIER_LABEL: Record<ChemistLinkTier, string> = { PRIMARY: "Primary", SECONDARY: "Secondary", TERRITORY: "Territory" };

/** True while this doctor holds an ACTIVE PRIMARY chemist (a second PRIMARY is refused server-side). */
export const hasActivePrimaryChemist = (doctor: Pick<DirectoryDoctor, "linkedChemists">): boolean =>
  doctor.linkedChemists.some((link) => link.tier === "PRIMARY" && link.status === "ACTIVE");

/** Human label for the approval badge on a card or profile. */
export function approvalLabel(status: string): string {
  if (status === "ACTIVE") return "Active";
  if (status === "PENDING_APPROVAL") return "Pending Approval";
  if (status === "PIN_REDROP_REQUIRED") return "Pin Re-drop Needed";
  return status;
}
