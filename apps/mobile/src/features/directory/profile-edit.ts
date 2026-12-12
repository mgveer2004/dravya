import {
  MR_CHEMIST_FILL_ONCE_FIELDS,
  MR_DOCTOR_FILL_ONCE_FIELDS,
  MrUpdateChemistRequestSchema,
  MrUpdateDoctorRequestSchema,
  type MrChemistField,
  type MrDoctorField,
  type MrUpdateChemistRequest,
  type MrUpdateDoctorRequest,
} from "@dravya/shared";
import { ApiError, NetworkError } from "../../api/errors";
import type { DirectoryChemist, DirectoryDoctor } from "./models";
import { CLINIC_TIER_OPTIONS, GENDER_OPTIONS, OPD_OPTIONS } from "./profile-options";

/**
 * MR profile edits, 3 tiers (mirrors PATCH /api/doctors|chemists/:id and guard_entity_update):
 *   - editable: contact channels (+ the doctor's OPD window), changed or cleared any time;
 *   - fill_once: Clinic Tier, Gender, Medical Reg. No., Drug License No.: set once while empty, then only the ASM;
 *   - everything else is locked and never offered.
 */

export type ProfileField = MrDoctorField | MrChemistField;
export type FieldTier = "editable" | "fill_once";
/** What tapping a field does: `add` (empty), `edit` (filled + editable), or nothing (locked / offline row). */
export type FieldAction = { field: ProfileField; mode: "add" | "edit" };

type Option = { value: string; label: string };
export type FieldSpec = {
  label: string;
  control: "chips" | "text";
  options?: readonly Option[];
  keyboard?: "phone-pad" | "email-address" | "default";
  placeholder?: string;
  autoCapitalize?: "none" | "characters";
};

export const FIELD_SPEC: Record<ProfileField, FieldSpec> = {
  phone: { label: "Phone", control: "text", keyboard: "phone-pad", placeholder: "10-digit mobile" },
  whatsapp_number: { label: "WhatsApp", control: "text", keyboard: "phone-pad", placeholder: "10-digit mobile" },
  email: { label: "Email", control: "text", keyboard: "email-address", placeholder: "name@example.com", autoCapitalize: "none" },
  opd_window: { label: "OPD Window", control: "chips", options: OPD_OPTIONS },
  category: { label: "Clinic Tier", control: "chips", options: CLINIC_TIER_OPTIONS },
  gender: { label: "Gender", control: "chips", options: GENDER_OPTIONS },
  medical_reg_number: { label: "Medical Reg. No.", control: "text", placeholder: "e.g. KMC-12345", autoCapitalize: "characters" },
  drug_license_number: { label: "Drug License No.", control: "text", placeholder: "e.g. KA-B21-123456", autoCapitalize: "characters" },
};

const FILL_ONCE: ReadonlySet<string> = new Set<string>([...MR_DOCTOR_FILL_ONCE_FIELDS, ...MR_CHEMIST_FILL_ONCE_FIELDS]);

export const fieldTier = (field: ProfileField): FieldTier => (FILL_ONCE.has(field) ? "fill_once" : "editable");

export const FILL_ONCE_NOTICE = "Once saved, this can only be changed by your ASM.";
export const OFFLINE_ROW_NOTE = "Details can be updated once synced";

/** Server rows the MR may still edit: never a local outbox preview, never a REJECTED / INACTIVE row. */
export const canEditProfile = (entity: Pick<DirectoryDoctor | DirectoryChemist, "status" | "localSync">): boolean =>
  entity.localSync === null && entity.status !== "REJECTED" && entity.status !== "INACTIVE";

const isEmpty = (value: string | null | undefined): boolean => value === null || value === undefined || value.trim() === "";

/** `+ Add` while empty; `Edit` when filled and editable; null once a fill-once field is set (or editing is off). */
export function fieldAction(field: ProfileField, value: string | null, canEdit: boolean): FieldAction | null {
  if (!canEdit) return null;
  if (isEmpty(value)) return { field, mode: "add" };
  return fieldTier(field) === "editable" ? { field, mode: "edit" } : null;
}

/** Current stored value of an editable field, for prefilling the modal. */
export function currentValue(entity: DirectoryDoctor | DirectoryChemist, field: ProfileField): string | null {
  switch (field) {
    case "phone":
      return entity.phone;
    case "whatsapp_number":
      return entity.whatsappNumber;
    case "email":
      return entity.email;
    case "drug_license_number":
      return entity.kind === "chemist" ? entity.drugLicenseNumber : null;
    case "opd_window":
      return entity.kind === "doctor" ? entity.opdWindow : null;
    case "category":
      return entity.kind === "doctor" ? entity.category : null;
    case "gender":
      return entity.kind === "doctor" ? entity.gender : null;
    case "medical_reg_number":
      return entity.kind === "doctor" ? entity.medicalRegNumber : null;
  }
}

export type PatchResult =
  | { ok: true; kind: "doctor"; body: MrUpdateDoctorRequest }
  | { ok: true; kind: "chemist"; body: MrUpdateChemistRequest }
  | { ok: false; error: string };
export type ProfilePatch = Extract<PatchResult, { ok: true }>;

/** Swaps the saved row into a cached directory snapshot so the profile and list show it before the refetch lands. */
export function applyProfileUpdate<S extends { doctors: DirectoryDoctor[]; chemists: DirectoryChemist[] }>(snapshot: S, updated: DirectoryDoctor | DirectoryChemist): S {
  if (updated.kind === "doctor") return { ...snapshot, doctors: snapshot.doctors.map((row) => (row.id === updated.id ? updated : row)) };
  return { ...snapshot, chemists: snapshot.chemists.map((row) => (row.id === updated.id ? updated : row)) };
}

const INVALID: Record<ProfileField, string> = {
  phone: "Enter a valid phone number.",
  whatsapp_number: "Enter a valid WhatsApp number.",
  email: "Enter a valid email address.",
  opd_window: "Choose an OPD window.",
  category: "Choose a clinic tier.",
  gender: "Choose a gender.",
  medical_reg_number: "Enter a valid medical registration number.",
  drug_license_number: "Enter a valid drug license number.",
};

/**
 * Strict one-field PATCH body. An emptied editable field clears it (`null`); a fill-once field can never be cleared,
 * so an empty value is an inline error instead of a request.
 */
export function buildProfilePatch(kind: "doctor" | "chemist", field: ProfileField, raw: string | null): PatchResult {
  const text = raw?.trim() ?? "";
  if (text === "" && fieldTier(field) === "fill_once") return { ok: false, error: `${FIELD_SPEC[field].label} is required to save.` };
  const value = text === "" ? null : text;
  if (kind === "doctor") {
    const parsed = MrUpdateDoctorRequestSchema.safeParse({ [field]: value });
    return parsed.success ? { ok: true, kind, body: parsed.data } : { ok: false, error: INVALID[field] };
  }
  const parsed = MrUpdateChemistRequestSchema.safeParse({ [field]: value });
  return parsed.success ? { ok: true, kind, body: parsed.data } : { ok: false, error: INVALID[field] };
}

const MESSAGES: Record<string, string> = {
  FIELD_ALREADY_SET: "This was already filled in. Only your ASM can change it now.",
  DOCTOR_NOT_EDITABLE: "This doctor's details cannot be changed right now.",
  CHEMIST_NOT_EDITABLE: "This chemist's details cannot be changed right now.",
  DOCTOR_NOT_FOUND: "This doctor is no longer in your directory.",
  CHEMIST_NOT_FOUND: "This chemist is no longer in your directory.",
  DUPLICATE_DRUG_LICENSE: "Another chemist already uses this drug license number.",
  VALIDATION_ERROR: "Please check the value and try again.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
};

/** Plain-language reason a profile save failed (never exposes internals). Editing needs the server, so nothing is queued. */
export function describeProfileEditError(err: unknown): string {
  if (err instanceof NetworkError) return "No connection. Saving details needs internet, so connect and try again.";
  if (err instanceof ApiError) return MESSAGES[err.code] ?? (err.status === 403 ? "You do not have permission to change this." : "We could not save this. Please try again.");
  return "We could not save this. Please try again.";
}
