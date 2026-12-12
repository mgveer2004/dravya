import {
  CHEMIST_CUSTOMER_STATUSES,
  DOCTOR_CATEGORIES,
  DOCTOR_GENDERS,
  DOCTOR_QUALIFICATIONS,
  OPD_WINDOWS,
  type CustomerStatus,
  type DoctorGender,
  type DoctorQualification,
  type OpdWindow,
} from "@dravya/shared";
import { CLINIC_TIER_FULL_LABEL } from "./models";

/** Display labels for the 5-section Add Doctor / Add Chemist choice fields (values are the shared enums). */

export const GENDER_LABEL: Record<DoctorGender, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other", PREFER_NOT_TO_SAY: "Prefer not to say" };
export const OPD_LABEL: Record<OpdWindow, string> = { MORNING: "Morning OPD", EVENING: "Evening OPD", BOTH: "Both" };
const STATUS_COPY: Record<CustomerStatus, { label: string; sublabel: string }> = {
  NEW: { label: "New", sublabel: "Prospect, not buying yet" },
  EXISTING: { label: "Existing", sublabel: "Already buying Dravya" },
};

export const GENDER_OPTIONS = DOCTOR_GENDERS.map((value) => ({ value, label: GENDER_LABEL[value] }));

export const QUALIFICATION_OPTIONS = DOCTOR_QUALIFICATIONS.map((value: DoctorQualification) => ({ value, label: value === "OTHER" ? "Other" : value }));

export const OPD_OPTIONS = OPD_WINDOWS.map((value) => ({ value, label: OPD_LABEL[value] }));

export const CLINIC_TIER_OPTIONS = DOCTOR_CATEGORIES.map((value) => ({ value, label: CLINIC_TIER_FULL_LABEL[value] }));

export const DISPENSING_OPTIONS = [
  { value: "YES", label: "Yes" },
  { value: "NO", label: "No" },
] as const;

export const CUSTOMER_STATUS_OPTIONS = CHEMIST_CUSTOMER_STATUSES.map((value) => ({ value, ...STATUS_COPY[value] }));

export const DISPENSING_NOTE = "Dispensing doctors dispense medicines directly and have no linked chemists.";
