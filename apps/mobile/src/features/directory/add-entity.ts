import {
  CreateChemistRequestSchema,
  CreateDoctorRequestSchema,
  isSpecialty,
  SPECIALTIES,
  type ConsentRecordPayload,
  type CreateChemistRequest,
  type CreateDoctorRequest,
  type CustomerStatus,
  type DoctorCategory,
  type DoctorGender,
  type DoctorQualification,
  type FacilityType,
  type GeoPoint,
  type OpdWindow,
  type Specialty,
} from "@dravya/shared";
import type { MainGateDto } from "../../api/directory-models";
import type { EntityPreview } from "../../storage/entity-outbox";
import type { VerifiedPin } from "./gps-pin";
import { livePinFields } from "./live-pin";
import type { DirectoryDoctor } from "./models";
import type { TerritorySelection, TerritoryTree } from "./territory-picker";
import { toLinkedChemistInputs, toLinkedDoctorInputs, validateChemistSelections, type LinkSelection } from "./tiered-links";

/**
 * Pure form model for the 5-section "+ Add" (Doctor | Chemist): drafts, validation, request building and the DPDP
 * consent records that follow a successful create. No React, no network, so every rule is unit-tested in Node.
 */

/** Version of the notice read to the doctor / chemist when consent is captured (append-only evidence). */
export const ENTITY_CONSENT_NOTICE_VERSION = "2026-12-entity-v1";
export const CONSENT_CAPTURE_METHOD = "MR_ASSISTED_APP";
export const HOSPITAL_SUGGESTION_LIMIT = 8;

export type ConsentDraft = {
  /** Required: the person agrees to Dravya processing their professional contact details. */
  dataProcessing: boolean;
};

export const EMPTY_CONSENT: ConsentDraft = { dataProcessing: false };

/** The single required DPDP checkbox on Add Doctor / Add Chemist. */
export const CONSENT_LABEL: Record<"doctor" | "chemist", string> = {
  doctor:
    "Confirmed that the doctor consents to Dravya storing their professional details and clinic location strictly for identity verification and Dravya field operations.",
  chemist:
    "Confirmed that the chemist consents to Dravya storing their professional details and shop location strictly for identity verification and Dravya field operations.",
};

/** Pin Mode card copy: what kind of place each mode is for, never the internal geofence numbers. */
export const PIN_MODE_COPY: Record<FacilityType, { title: string; copy: string }> = {
  FRONT_DOOR: { title: "Front Door", copy: "Single clinic, chamber, or polyclinic with a direct entrance." },
  MAIN_GATE: { title: "Main Gate", copy: "Large multi-building hospital or medical campus with an outer main gate." },
};

/** Main Gate only: a brand-new hospital gate pin, or join an existing ACTIVE hospital and reuse its shared pin (Rule 3A). */
export type GateMode = "NEW" | "JOIN";

/** An ACTIVE Main Gate hospital of the chosen Micro-Area (its pin-owning gate doctor's id is the facility id). */
export type JoinedHospital = { id: string; name: string; latitude: number; longitude: number; address: string | null; doctorCount: number };

export type DoctorDraft = {
  microAreaId: string | null;
  // Section 1: basic info
  fullName: string;
  gender: DoctorGender | null;
  qualification: DoctorQualification | null;
  /** Select-only: one of the canonical SPECIALTIES, never typed. */
  specialty: Specialty | null;
  /** Clinic / hospital name (taken from the hospital when one is joined). */
  facilityName: string;
  medicalRegNumber: string;
  // Section 2: practice operations
  isDispensing: boolean | null;
  opdWindow: OpdWindow | null;
  /** Optional Clinic Tier (Class A / B / C); once on the server only the ASM changes it. */
  clinicTier: DoctorCategory | null;
  // Section 3: contact
  phone: string;
  whatsappNumber: string;
  email: string;
  // Section 4: pin
  facilityType: FacilityType | null;
  gateMode: GateMode;
  joinedHospital: JoinedHospital | null;
  /** The locked <= 20 m live fix, saved exactly as captured. */
  pin: VerifiedPin | null;
  address: string;
  // Section 5: tiered chemist links (always empty for a dispensing doctor)
  linkedChemists: LinkSelection[];
  consent: ConsentDraft;
};

export type ChemistDraft = {
  microAreaId: string | null;
  // Section 1: identity
  name: string;
  ownerName: string;
  customerStatus: CustomerStatus | null;
  drugLicenseNumber: string;
  // Section 3: contact
  phone: string;
  whatsappNumber: string;
  email: string;
  // Section 4: pin
  pin: VerifiedPin | null;
  address: string;
  // Section 5: tiered doctor links
  linkedDoctors: LinkSelection[];
  consent: ConsentDraft;
};

export const EMPTY_DOCTOR_DRAFT: DoctorDraft = {
  microAreaId: null,
  fullName: "",
  gender: null,
  qualification: null,
  specialty: null,
  facilityName: "",
  medicalRegNumber: "",
  isDispensing: null,
  opdWindow: null,
  clinicTier: null,
  phone: "",
  whatsappNumber: "",
  email: "",
  facilityType: null,
  gateMode: "NEW",
  joinedHospital: null,
  pin: null,
  address: "",
  linkedChemists: [],
  consent: EMPTY_CONSENT,
};

export const EMPTY_CHEMIST_DRAFT: ChemistDraft = {
  microAreaId: null,
  name: "",
  ownerName: "",
  customerStatus: null,
  drugLicenseNumber: "",
  phone: "",
  whatsappNumber: "",
  email: "",
  pin: null,
  address: "",
  linkedDoctors: [],
  consent: EMPTY_CONSENT,
};

export type FieldErrors<K extends string> = Partial<Record<K | "form", string>>;
export type DoctorField =
  | "microAreaId"
  | "fullName"
  | "specialty"
  | "facilityName"
  | "medicalRegNumber"
  | "isDispensing"
  | "phone"
  | "whatsappNumber"
  | "email"
  | "facilityType"
  | "joinedHospital"
  | "pin"
  | "address"
  | "linkedChemists"
  | "consent";
export type ChemistField =
  | "microAreaId"
  | "name"
  | "ownerName"
  | "customerStatus"
  | "drugLicenseNumber"
  | "phone"
  | "whatsappNumber"
  | "email"
  | "pin"
  | "address"
  | "linkedDoctors"
  | "consent";

export type Validation<T, K extends string> = { ok: true; request: T } | { ok: false; errors: FieldErrors<K> };

const collapse = (text: string): string => text.trim().replace(/\s+/g, " ");
const normalize = (text: string): string => collapse(text).toLowerCase();
const optional = (text: string): string | undefined => {
  const value = collapse(text);
  return value === "" ? undefined : value;
};

/* -------------------------------------------------------------------------- */
/* Draft transitions                                                          */
/* -------------------------------------------------------------------------- */

/** Front Door always captures its own pin; a live pin already locked stays valid when switching between modes. */
export function setFacilityType(draft: DoctorDraft, facilityType: FacilityType): DoctorDraft {
  if (draft.facilityType === facilityType) return draft;
  return { ...draft, facilityType, gateMode: "NEW", joinedHospital: null, facilityName: draft.joinedHospital ? "" : draft.facilityName };
}

/** `New Hospital Main Gate` vs `Join Existing Hospital`. Leaving JOIN forgets the borrowed hospital and its name. */
export function setGateMode(draft: DoctorDraft, gateMode: GateMode): DoctorDraft {
  if (draft.gateMode === gateMode) return draft;
  return { ...draft, gateMode, joinedHospital: null, facilityName: draft.joinedHospital ? "" : draft.facilityName };
}

/** Joining reuses the hospital's shared pin and name; the landmark is pre-filled from the hospital when still empty. */
export function joinHospital(draft: DoctorDraft, hospital: JoinedHospital): DoctorDraft {
  return {
    ...draft,
    facilityType: "MAIN_GATE",
    gateMode: "JOIN",
    joinedHospital: hospital,
    facilityName: hospital.name,
    address: collapse(draft.address) === "" ? (hospital.address ?? "") : draft.address,
  };
}

/** Rule 2A: `Dispensing Doctor = Yes` hides Section 5 and clears every chemist link. */
export function setDispensing(draft: DoctorDraft, isDispensing: boolean): DoctorDraft {
  return { ...draft, isDispensing, linkedChemists: isDispensing ? [] : draft.linkedChemists };
}

export const isLinkSectionVisible = (draft: Pick<DoctorDraft, "isDispensing">): boolean => draft.isDispensing !== true;

export const isJoiningHospital = (draft: Pick<DoctorDraft, "facilityType" | "gateMode">): boolean =>
  draft.facilityType === "MAIN_GATE" && draft.gateMode === "JOIN";

/** Where the doctor's facility is: the joined hospital's shared pin, else the locked live pin. */
export function doctorPoint(draft: Pick<DoctorDraft, "facilityType" | "gateMode" | "joinedHospital" | "pin">): GeoPoint | null {
  if (isJoiningHospital(draft)) return draft.joinedHospital ? { latitude: draft.joinedHospital.latitude, longitude: draft.joinedHospital.longitude } : null;
  return draft.pin ? { latitude: draft.pin.latitude, longitude: draft.pin.longitude } : null;
}

export const chemistPoint = (draft: Pick<ChemistDraft, "pin">): GeoPoint | null =>
  draft.pin ? { latitude: draft.pin.latitude, longitude: draft.pin.longitude } : null;

/** Submit stays disabled until a <= 20 m live pin is locked (or an existing Main Gate hospital is joined). */
export const isDoctorPinReady = (draft: DoctorDraft): boolean => (isJoiningHospital(draft) ? draft.joinedHospital !== null : draft.pin !== null);

/* -------------------------------------------------------------------------- */
/* Join Existing Hospital                                                     */
/* -------------------------------------------------------------------------- */

export const toJoinedHospital = (gate: MainGateDto): JoinedHospital => ({
  id: gate.id,
  name: collapse(gate.clinic_name ?? "") || gate.gate_doctor_name,
  latitude: gate.latitude,
  longitude: gate.longitude,
  address: gate.address,
  doctorCount: gate.doctor_count,
});

/**
 * Offline fallback for GET /api/doctors/main-gates: ACTIVE pin-owning Main Gate doctors of the Micro-Area from the
 * cached directory, each counted with the ACTIVE doctors sharing its pin.
 */
export function hospitalsFromDirectory(doctors: readonly DirectoryDoctor[], microAreaId: string | null): JoinedHospital[] {
  if (microAreaId === null) return [];
  const active = doctors.filter((doctor) => doctor.status === "ACTIVE" && doctor.localSync === null && doctor.microAreaId === microAreaId);
  return active
    .filter((doctor) => doctor.facilityType === "MAIN_GATE" && doctor.sharedFacilityId === null)
    .map((gate) => ({
      id: gate.id,
      name: collapse(gate.facilityName ?? "") || gate.name,
      latitude: gate.latitude,
      longitude: gate.longitude,
      address: gate.address,
      doctorCount: 1 + active.filter((doctor) => doctor.sharedFacilityId === gate.id).length,
    }));
}

export function filterHospitals(hospitals: readonly JoinedHospital[], query: string): JoinedHospital[] {
  const needle = normalize(query);
  return hospitals
    .filter((hospital) => needle === "" || normalize(`${hospital.name} ${hospital.address ?? ""}`).includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
    .slice(0, HOSPITAL_SUGGESTION_LIMIT);
}

/** Select-only Specialty sheet: the canonical list in its published order. */
export const SPECIALTY_OPTIONS: readonly { id: Specialty; label: string }[] = SPECIALTIES.map((value) => ({ id: value, label: value }));

/* -------------------------------------------------------------------------- */
/* Validation -> strict API request                                           */
/* -------------------------------------------------------------------------- */

const CONSENT_REQUIRED = "Consent to data processing is required before you can submit.";

const contactFieldsOf = (draft: { phone: string; whatsappNumber: string; email: string }) => ({
  phone: optional(draft.phone),
  whatsapp_number: optional(draft.whatsappNumber),
  email: optional(draft.email)?.toLowerCase(),
});

/** Drops unset keys so the request (and any queued outbox payload) carries only what the MR entered. */
const compact = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

type IssueMap<K extends string> = Readonly<Record<string, { field: K; message: string }>>;

const PIN_ISSUE = "The pin must be your live GPS fix. Tap Re-lock Live GPS and try again.";

const DOCTOR_ISSUES: IssueMap<DoctorField> = {
  full_name: { field: "fullName", message: "Enter the doctor's full name (letters or digits)." },
  clinic_name: { field: "facilityName", message: "Enter a shorter clinic / hospital name." },
  specialty: { field: "specialty", message: "Choose a specialty from the list." },
  medical_reg_number: { field: "medicalRegNumber", message: "Enter a valid registration number (3 to 40 letters or digits)." },
  phone: { field: "phone", message: "Enter a valid mobile number." },
  whatsapp_number: { field: "whatsappNumber", message: "Enter a valid WhatsApp number." },
  email: { field: "email", message: "Enter a valid email address." },
  address: { field: "address", message: "Keep the landmark / address under 300 characters." },
  latitude: { field: "pin", message: PIN_ISSUE },
  longitude: { field: "pin", message: PIN_ISSUE },
  pin_accuracy_meters: { field: "pin", message: PIN_ISSUE },
  gps_anchor_lat: { field: "pin", message: PIN_ISSUE },
  existing_facility_id: { field: "joinedHospital", message: "Pick the hospital again." },
  linked_chemists: { field: "linkedChemists", message: "Check the linked chemists: one Primary at most, each chemist once." },
};

const CHEMIST_ISSUES: IssueMap<ChemistField> = {
  name: { field: "name", message: "Enter the shop name (letters or digits)." },
  owner_name: { field: "ownerName", message: "Enter a shorter owner name." },
  drug_license_number: { field: "drugLicenseNumber", message: "Enter a valid drug license number (3 to 40 characters)." },
  phone: { field: "phone", message: "Enter a valid store number." },
  whatsapp_number: { field: "whatsappNumber", message: "Enter a valid WhatsApp number." },
  email: { field: "email", message: "Enter a valid email address." },
  address: { field: "address", message: "Keep the landmark / address under 300 characters." },
  latitude: { field: "pin", message: PIN_ISSUE },
  longitude: { field: "pin", message: PIN_ISSUE },
  pin_accuracy_meters: { field: "pin", message: PIN_ISSUE },
  gps_anchor_lat: { field: "pin", message: PIN_ISSUE },
  linked_doctors: { field: "linkedDoctors", message: "Each doctor can be linked once." },
};

function issueErrors<K extends string>(issues: readonly { path: readonly PropertyKey[] }[], map: IssueMap<K>): FieldErrors<K> {
  const errors: FieldErrors<K> = {};
  for (const issue of issues) {
    const mapped = map[String(issue.path[0] ?? "")];
    if (mapped) errors[mapped.field] ??= mapped.message;
    else errors.form ??= "Check the details and try again.";
  }
  return errors;
}

export function validateDoctorDraft(draft: DoctorDraft, clientUuid?: string): Validation<CreateDoctorRequest, DoctorField> {
  const errors: FieldErrors<DoctorField> = {};
  const joining = isJoiningHospital(draft);
  const fullName = collapse(draft.fullName);
  const specialty = draft.specialty !== null && isSpecialty(draft.specialty) ? draft.specialty : null;
  const facilityName = collapse(draft.facilityName);

  if (draft.microAreaId === null) errors.microAreaId = "Choose the Micro-Area this doctor practises in.";
  if (fullName.length < 2) errors.fullName = "Enter the doctor's full name.";
  if (specialty === null) errors.specialty = "Choose a specialty from the list.";
  if (!joining && facilityName === "") errors.facilityName = "Enter the clinic / hospital name.";
  if (draft.isDispensing === null) errors.isDispensing = "Choose whether this doctor dispenses medicines.";
  if (draft.facilityType === null) errors.facilityType = "Choose Front Door (clinic) or Main Gate (hospital).";
  else if (joining && draft.joinedHospital === null) errors.joinedHospital = "Pick the hospital to join, or choose New Hospital Main Gate.";
  else if (!joining && draft.pin === null) errors.pin = "Lock your live GPS pin while standing at the entrance.";
  if (collapse(draft.address) === "") errors.address = "Enter a landmark or street address.";
  const links = draft.isDispensing === true ? [] : draft.linkedChemists;
  const linkError = validateChemistSelections(links);
  if (linkError) errors.linkedChemists = linkError;
  if (!draft.consent.dataProcessing) errors.consent = CONSENT_REQUIRED;
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const parsed = CreateDoctorRequestSchema.safeParse(
    compact({
      client_uuid: clientUuid,
      micro_area_id: draft.microAreaId,
      full_name: fullName,
      gender: draft.gender ?? undefined,
      qualification: draft.qualification ?? undefined,
      specialty,
      clinic_name: joining ? undefined : facilityName,
      medical_reg_number: optional(draft.medicalRegNumber),
      is_dispensing: draft.isDispensing === true,
      opd_window: draft.opdWindow ?? undefined,
      category: draft.clinicTier ?? undefined,
      ...contactFieldsOf(draft),
      facility_type: draft.facilityType,
      address: collapse(draft.address),
      ...(joining ? { existing_facility_id: draft.joinedHospital!.id } : livePinFields(draft.pin!)),
      linked_chemists: links.length > 0 ? toLinkedChemistInputs(links) : undefined,
    }),
  );
  return parsed.success ? { ok: true, request: parsed.data } : { ok: false, errors: issueErrors(parsed.error.issues, DOCTOR_ISSUES) };
}

export function validateChemistDraft(draft: ChemistDraft, clientUuid?: string): Validation<CreateChemistRequest, ChemistField> {
  const errors: FieldErrors<ChemistField> = {};
  const name = collapse(draft.name);
  const ownerName = collapse(draft.ownerName);

  if (draft.microAreaId === null) errors.microAreaId = "Choose the Micro-Area this chemist trades in.";
  if (name.length < 2) errors.name = "Enter the shop name.";
  if (ownerName === "") errors.ownerName = "Enter the chemist / owner name.";
  if (draft.customerStatus === null) errors.customerStatus = "Choose New or Existing.";
  if (draft.pin === null) errors.pin = "Lock your live GPS pin while standing at the shop entrance.";
  if (collapse(draft.address) === "") errors.address = "Enter a landmark or street address.";
  if (!draft.consent.dataProcessing) errors.consent = CONSENT_REQUIRED;
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const parsed = CreateChemistRequestSchema.safeParse(
    compact({
      client_uuid: clientUuid,
      micro_area_id: draft.microAreaId,
      name,
      owner_name: ownerName,
      customer_status: draft.customerStatus,
      drug_license_number: optional(draft.drugLicenseNumber),
      ...contactFieldsOf(draft),
      address: collapse(draft.address),
      ...livePinFields(draft.pin!),
      linked_doctors: draft.linkedDoctors.length > 0 ? toLinkedDoctorInputs(draft.linkedDoctors) : undefined,
    }),
  );
  return parsed.success ? { ok: true, request: parsed.data } : { ok: false, errors: issueErrors(parsed.error.issues, CHEMIST_ISSUES) };
}

/**
 * Labels + facility point captured at submit time so an offline submission reads like a real Directory row (the
 * joined hospital's shared pin is not part of the request, so the point is passed in explicitly).
 */
export function buildEntityPreview(tree: TerritoryTree, selection: TerritorySelection, point: GeoPoint): EntityPreview {
  const area = tree.areas.find((candidate) => candidate.id === selection.areaId) ?? null;
  const microArea = area?.microAreas.find((candidate) => candidate.id === selection.microAreaId) ?? null;
  return {
    micro_area_name: microArea?.name ?? null,
    area_id: area?.id ?? null,
    area_code: area?.code ?? null,
    area_name: area?.name ?? null,
    latitude: point.latitude,
    longitude: point.longitude,
  };
}

/* -------------------------------------------------------------------------- */
/* DPDP consent -> CONSENT_RECORD outbox items                                */
/* -------------------------------------------------------------------------- */

/**
 * The append-only consent rows for a freshly created entity: DATA_PROCESSING always (the form blocks submit without
 * it). WHATSAPP_MEDICAL_UPDATES is no longer asked, so it is only replayed for outbox rows queued by an older build
 * that did ask (`whatsappMedicalUpdates` present).
 */
export function buildConsentRecords(
  target: { kind: "doctor" | "chemist"; id: string },
  consent: ConsentDraft & { whatsappMedicalUpdates?: boolean | undefined },
): ConsentRecordPayload[] {
  const base = {
    notice_version: ENTITY_CONSENT_NOTICE_VERSION,
    evidence: { method: CONSENT_CAPTURE_METHOD, channel: "in_person" },
    ...(target.kind === "doctor"
      ? ({ target_type: "DOCTOR", doctor_id: target.id } as const)
      : ({ target_type: "CHEMIST", chemist_id: target.id } as const)),
  };
  return [
    { ...base, consent_type: "DATA_PROCESSING", granted: consent.dataProcessing },
    ...(consent.whatsappMedicalUpdates === undefined
      ? []
      : [{ ...base, consent_type: "WHATSAPP_MEDICAL_UPDATES", granted: consent.whatsappMedicalUpdates } as const]),
  ];
}
