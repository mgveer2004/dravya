import { isSpecialty } from "@dravya/shared";
import { APP_META, deleteMeta, getMeta, setMeta, type MetaValue } from "../../storage/app-meta";
import type { SqlDatabase } from "../../storage/sql";
import { EMPTY_CHEMIST_DRAFT, EMPTY_DOCTOR_DRAFT, type ChemistDraft, type DoctorDraft } from "./add-entity";
import type { LinkSelection } from "./tiered-links";
import { EMPTY_SELECTION, type TerritorySelection } from "./territory-picker";

/**
 * Auto-saved "+ Add" drafts, kept in the encrypted on-device app_meta table (zero new packages). Only typed text and
 * picker choices are saved: no coordinates (live pin or joined hospital pin) and no DPDP consent ticks
 * are ever written to or restored from a draft.
 */

export type DraftKind = "doctor" | "chemist";
export type DoctorDraftRecord = MetaValue<typeof APP_META.addDoctorDraft>;
export type ChemistDraftRecord = MetaValue<typeof APP_META.addChemistDraft>;

/** `joinedHospitalId` is resolved against the live hospital list by the form (the draft never holds its pin). */
export type RestoredDoctorDraft = { draft: DoctorDraft; selection: TerritorySelection; joinedHospitalId: string | null };
export type RestoredChemistDraft = { draft: ChemistDraft; selection: TerritorySelection };

/** Autosave waits for this much typing silence so SQLite is not written on every keystroke. */
export const DRAFT_SAVE_DEBOUNCE_MS = 600;

const trimmedEmpty = (text: string) => text.trim().length === 0;

const selectionFields = (selection: TerritorySelection, now: Date) => ({
  state_id: selection.stateId,
  city_id: selection.cityId,
  area_id: selection.areaId,
  micro_area_id: selection.microAreaId,
  saved_at: now.toISOString(),
});

const selectionOf = (record: { state_id: string | null; city_id: string | null; area_id: string | null; micro_area_id: string | null }): TerritorySelection => ({
  stateId: record.state_id,
  cityId: record.city_id,
  areaId: record.area_id,
  microAreaId: record.micro_area_id,
});

const linksToRecord = (links: readonly LinkSelection[]) => links.map((link) => ({ partner_id: link.partnerId, tier: link.tier }));
const linksFromRecord = (links: readonly { partner_id: string; tier: LinkSelection["tier"] }[]): LinkSelection[] =>
  links.map((link) => ({ partnerId: link.partner_id, tier: link.tier }));

/** Nothing the MR typed or chose beyond what the form pre-selects: not worth keeping a draft for. */
export function isDoctorDraftBlank(draft: DoctorDraft): boolean {
  return (
    [draft.fullName, draft.facilityName, draft.medicalRegNumber, draft.phone, draft.whatsappNumber, draft.email, draft.address].every(trimmedEmpty) &&
    draft.specialty === null &&
    draft.gender === null &&
    draft.qualification === null &&
    draft.isDispensing === null &&
    draft.opdWindow === null &&
    draft.clinicTier === null &&
    draft.facilityType === null &&
    draft.linkedChemists.length === 0
  );
}

export function isChemistDraftBlank(draft: ChemistDraft): boolean {
  return (
    [draft.name, draft.ownerName, draft.drugLicenseNumber, draft.phone, draft.whatsappNumber, draft.email, draft.address].every(trimmedEmpty) &&
    draft.customerStatus === null &&
    draft.linkedDoctors.length === 0
  );
}

export function toDoctorRecord(draft: DoctorDraft, selection: TerritorySelection, now: Date = new Date()): DoctorDraftRecord {
  return {
    ...selectionFields(selection, now),
    full_name: draft.fullName,
    gender: draft.gender,
    qualification: draft.qualification,
    specialty: draft.specialty ?? "",
    facility_name: draft.joinedHospital ? "" : draft.facilityName,
    medical_reg_number: draft.medicalRegNumber,
    is_dispensing: draft.isDispensing,
    opd_window: draft.opdWindow,
    category: draft.clinicTier,
    phone: draft.phone,
    whatsapp_number: draft.whatsappNumber,
    email: draft.email,
    facility_type: draft.facilityType,
    gate_mode: draft.gateMode,
    joined_hospital_id: draft.joinedHospital?.id ?? null,
    address: draft.address,
    linked_chemists: linksToRecord(draft.isDispensing === true ? [] : draft.linkedChemists),
  };
}

export function fromDoctorRecord(record: DoctorDraftRecord): RestoredDoctorDraft {
  const selection = selectionOf(record);
  return {
    selection,
    joinedHospitalId: record.facility_type === "MAIN_GATE" && record.gate_mode === "JOIN" ? record.joined_hospital_id : null,
    draft: {
      ...EMPTY_DOCTOR_DRAFT,
      microAreaId: selection.microAreaId,
      fullName: record.full_name,
      gender: record.gender,
      qualification: record.qualification,
      // Drafts from builds with a typed specialty: anything off the canonical list must be picked again.
      specialty: isSpecialty(record.specialty) ? record.specialty : null,
      facilityName: record.facility_name,
      medicalRegNumber: record.medical_reg_number,
      isDispensing: record.is_dispensing,
      opdWindow: record.opd_window,
      clinicTier: record.category,
      phone: record.phone,
      whatsappNumber: record.whatsapp_number,
      email: record.email,
      facilityType: record.facility_type,
      gateMode: record.facility_type === "MAIN_GATE" ? record.gate_mode : "NEW",
      address: record.address,
      linkedChemists: record.is_dispensing === true ? [] : linksFromRecord(record.linked_chemists),
    },
  };
}

export function toChemistRecord(draft: ChemistDraft, selection: TerritorySelection, now: Date = new Date()): ChemistDraftRecord {
  return {
    ...selectionFields(selection, now),
    name: draft.name,
    owner_name: draft.ownerName,
    customer_status: draft.customerStatus,
    drug_license_number: draft.drugLicenseNumber,
    phone: draft.phone,
    whatsapp_number: draft.whatsappNumber,
    email: draft.email,
    address: draft.address,
    linked_doctors: linksToRecord(draft.linkedDoctors),
  };
}

export function fromChemistRecord(record: ChemistDraftRecord): RestoredChemistDraft {
  const selection = selectionOf(record);
  return {
    selection,
    draft: {
      ...EMPTY_CHEMIST_DRAFT,
      microAreaId: selection.microAreaId,
      name: record.name,
      ownerName: record.owner_name,
      customerStatus: record.customer_status,
      drugLicenseNumber: record.drug_license_number,
      phone: record.phone,
      whatsappNumber: record.whatsapp_number,
      email: record.email,
      address: record.address,
      linkedDoctors: linksFromRecord(record.linked_doctors),
    },
  };
}

/**
 * A restored selection must still exist in the MR's current territory (an Area may have been unassigned since the draft
 * was saved). Anything stale falls back to an empty selection so the picker never shows a ghost Area.
 */
export function sanitizeSelection(selection: TerritorySelection, validAreaIds: ReadonlySet<string>, validMicroAreaIds: ReadonlySet<string>): TerritorySelection {
  if (selection.areaId === null || !validAreaIds.has(selection.areaId)) return EMPTY_SELECTION;
  return { ...selection, microAreaId: selection.microAreaId !== null && validMicroAreaIds.has(selection.microAreaId) ? selection.microAreaId : null };
}

/** Thin persistence layer over app_meta. Failures never block the form: a draft is a convenience, not the source of truth. */
export function createDraftStore(getDb: () => Promise<SqlDatabase>) {
  return {
    async loadDoctor(): Promise<RestoredDoctorDraft | null> {
      try {
        const record = await getMeta(await getDb(), APP_META.addDoctorDraft);
        return record ? fromDoctorRecord(record) : null;
      } catch {
        return null;
      }
    },
    async loadChemist(): Promise<RestoredChemistDraft | null> {
      try {
        const record = await getMeta(await getDb(), APP_META.addChemistDraft);
        return record ? fromChemistRecord(record) : null;
      } catch {
        return null;
      }
    },
    /** A blank form clears the stored draft instead of saving an empty shell. */
    async saveDoctor(draft: DoctorDraft, selection: TerritorySelection, now: Date = new Date()): Promise<void> {
      try {
        const db = await getDb();
        if (isDoctorDraftBlank(draft)) await deleteMeta(db, APP_META.addDoctorDraft);
        else await setMeta(db, APP_META.addDoctorDraft, toDoctorRecord(draft, selection, now), now);
      } catch {
        /* best effort */
      }
    },
    async saveChemist(draft: ChemistDraft, selection: TerritorySelection, now: Date = new Date()): Promise<void> {
      try {
        const db = await getDb();
        if (isChemistDraftBlank(draft)) await deleteMeta(db, APP_META.addChemistDraft);
        else await setMeta(db, APP_META.addChemistDraft, toChemistRecord(draft, selection, now), now);
      } catch {
        /* best effort */
      }
    },
    async clear(kind: DraftKind): Promise<void> {
      try {
        await deleteMeta(await getDb(), kind === "doctor" ? APP_META.addDoctorDraft : APP_META.addChemistDraft);
      } catch {
        /* best effort */
      }
    },
  };
}

export type DraftStore = ReturnType<typeof createDraftStore>;
