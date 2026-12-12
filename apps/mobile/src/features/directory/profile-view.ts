import { linkTierRank, type DoctorGender, type OpdWindow } from "@dravya/shared";
import { addIstDays, getCurrentIstDateString } from "../../utils/ist-date";
import { CLINIC_TIER_FULL_LABEL, LINK_TIER_LABEL, approvalLabel, type DirectoryChemist, type DirectoryDoctor, type LocalSync, type TieredLink } from "./models";
import type { LinkedPartner } from "./profile";
import { fieldAction, type FieldAction, type ProfileField } from "./profile-edit";
import { GENDER_LABEL, OPD_LABEL } from "./profile-options";

/**
 * Pure view-models for the full-page Doctor / Chemist profile screens (no React, unit-tested in Node). Every fact is
 * shown once: the hero carries name, qualification / owner, facility, place, code and the status pills, so the details
 * grid never repeats them. Every MR-fillable field is always shown (`Not added` + `+ Add` while empty) so no gap hides.
 */

export type StatTile = { key: "month" | "career" | "last"; label: string; value: string };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** IST calendar days between two `YYYY-MM-DD` dates (b - a). */
const dayDiff = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * Last Visited, by IST calendar day: `Never`, `Today`, `Yesterday`, `Xd ago` (2–6 days), else `08 Dec`. A timestamp
 * from the future (clock skew) reads `Today`; an unparseable one reads `Never`.
 */
export function formatLastVisited(lastVisitedAt: string | null, now: Date = new Date()): string {
  if (lastVisitedAt === null) return "Never";
  const instant = new Date(lastVisitedAt);
  if (Number.isNaN(instant.getTime())) return "Never";
  const visitDay = getCurrentIstDateString(instant);
  const days = dayDiff(visitDay, getCurrentIstDateString(now));
  if (days <= 0) return "Today";
  if (visitDay === addIstDays(getCurrentIstDateString(now), -1)) return "Yesterday";
  if (days <= 6) return `${days}d ago`;
  const [, month, day] = visitDay.split("-");
  return `${day} ${MONTHS[Number(month) - 1]}`;
}

/** This Month (current IST month, SQL count), Career Total (all time) and Last Visited. */
export function visitStats(entity: { visitsThisMonth: number; totalCareerVisits: number; lastVisitedAt: string | null }, now: Date = new Date()): StatTile[] {
  return [
    { key: "month", label: "This Month", value: String(Math.max(0, entity.visitsThisMonth)) },
    { key: "career", label: "Career Total", value: String(Math.max(0, entity.totalCareerVisits)) },
    { key: "last", label: "Last Visited", value: formatLastVisited(entity.lastVisitedAt, now) },
  ];
}

/* -------------------------------------------------------------------------- */
/* Top bar + hero                                                             */
/* -------------------------------------------------------------------------- */

export type StatusPillView = { label: string; active: boolean };

/** Top-bar pill: `Active`, `Pending Approval`, `Pin Re-drop Needed`, or `Pending Sync` / `Sync Failed` for an outbox row. */
export function statusPill(status: string, localSync: LocalSync | null = null): StatusPillView {
  if (localSync) return { label: localSync.state === "SYNC_FAILED" ? "Sync Failed" : "Pending Sync", active: false };
  return {
    label: status === "ACTIVE" ? "Active" : status === "PIN_REDROP_REQUIRED" ? approvalLabel(status) : "Pending Approval",
    active: status === "ACTIVE",
  };
}

export type HeroPill = { key: "front_door" | "main_gate" | "new" | "existing" | "dispensing" | "independent"; label: string };

export type ProfileHero = {
  name: string;
  /** `MBBS · General Physician` for a doctor, `Owner: K. Lakshmi` for a chemist; null when nothing was captured. */
  subtitle: string | null;
  /** Clinic / hospital name (doctor only). */
  facility: string | null;
  /** `Area · Micro-Area`. */
  place: string | null;
  code: string;
  pills: HeroPill[];
};

const clean = (value: string | null | undefined): string | null => {
  const text = value?.replace(/\s+/g, " ").trim();
  return text ? text : null;
};

const joinDot = (parts: readonly (string | null)[]): string | null => {
  const kept = parts.filter((part): part is string => part !== null);
  return kept.length > 0 ? kept.join(" · ") : null;
};

/** `Devanahalli Test · Dev 4th Block` (Area name, else its code, then the Micro-Area). */
export const heroPlace = (place: Pick<DirectoryDoctor, "areaName" | "areaCode" | "microAreaName">): string | null =>
  joinDot([clean(place.areaName) ?? clean(place.areaCode), clean(place.microAreaName)]);

const CODE_PENDING = "Code assigned on approval";

export function doctorHero(doctor: DirectoryDoctor, dispensing: boolean): ProfileHero {
  const qualification = doctor.qualification === "OTHER" ? null : clean(doctor.qualification);
  return {
    name: doctor.name,
    subtitle: joinDot([qualification, clean(doctor.specialty)]),
    facility: clean(doctor.facilityName),
    place: heroPlace(doctor),
    code: doctor.code ?? CODE_PENDING,
    pills: [
      doctor.facilityType === "MAIN_GATE" ? { key: "main_gate", label: "Main Gate" } : { key: "front_door", label: "Front Door" },
      ...(dispensing ? [{ key: "dispensing", label: "Dispensing" } as const] : []),
    ],
  };
}

export function chemistHero(chemist: DirectoryChemist, independent: boolean): ProfileHero {
  const owner = clean(chemist.ownerName);
  return {
    name: chemist.name,
    subtitle: owner ? `Owner: ${owner}` : null,
    facility: null,
    place: heroPlace(chemist),
    code: chemist.code ?? CODE_PENDING,
    pills: [
      chemist.customerStatus === "EXISTING" ? { key: "existing", label: "Existing Customer" } : { key: "new", label: "New Prospect" },
      ...(independent ? [{ key: "independent", label: "Independent" } as const] : []),
    ],
  };
}

/* -------------------------------------------------------------------------- */
/* 1-tap contact strip                                                        */
/* -------------------------------------------------------------------------- */

export type ContactAction = { kind: "call" | "whatsapp" | "email"; label: string; value: string; url: string };

/** Digits for `wa.me`: an Indian 10-digit mobile (or `0`-prefixed 11) gains the `91` country code. */
export function whatsappDigits(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : null;
}

/** `tel:` keeps a single leading `+` and digits only, so a stored value can never smuggle another URI scheme. */
export function telHref(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 6 || digits.length > 15) return null;
  return `tel:${raw.trim().startsWith("+") ? "+" : ""}${digits}`;
}

/** Plain address only: no query string (`?cc=`, `?body=`) or encoded characters can ride along into the mail app. */
const EMAIL = /^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

export function mailtoHref(raw: string): string | null {
  const email = raw.trim();
  return EMAIL.test(email) && email.length <= 254 ? `mailto:${email}` : null;
}

export type ContactRow = { field: "phone" | "whatsapp_number" | "email"; kind: ContactAction["kind"]; label: string; value: string | null; action: FieldAction | null };

/** Phone / WhatsApp / Email, always all three: the value or null (`Not added`), with `+ Add` / `Edit` when editable. */
export function contactRows(entity: Pick<DirectoryDoctor, "phone" | "whatsappNumber" | "email">, canEdit: boolean): ContactRow[] {
  const rows: Omit<ContactRow, "action">[] = [
    { field: "phone", kind: "call", label: "Phone", value: clean(entity.phone) },
    { field: "whatsapp_number", kind: "whatsapp", label: "WhatsApp", value: clean(entity.whatsappNumber) },
    { field: "email", kind: "email", label: "Email", value: clean(entity.email) },
  ];
  return rows.map((row) => ({ ...row, action: fieldAction(row.field, row.value, canEdit) }));
}

/** Call / WhatsApp / Email, each only when its value exists and forms a safe link. */
export function contactActions(entity: Pick<DirectoryDoctor, "phone" | "whatsappNumber" | "email">): ContactAction[] {
  const actions: ContactAction[] = [];
  const phone = clean(entity.phone);
  const tel = phone ? telHref(phone) : null;
  if (phone && tel) actions.push({ kind: "call", label: "Call", value: phone, url: tel });
  const whatsapp = clean(entity.whatsappNumber);
  const wa = whatsapp ? whatsappDigits(whatsapp) : null;
  if (whatsapp && wa) actions.push({ kind: "whatsapp", label: "WhatsApp", value: whatsapp, url: `https://wa.me/${wa}` });
  const email = clean(entity.email);
  const mailto = email ? mailtoHref(email) : null;
  if (email && mailto) actions.push({ kind: "email", label: "Email", value: email, url: mailto });
  return actions;
}

/* -------------------------------------------------------------------------- */
/* Details grid                                                               */
/* -------------------------------------------------------------------------- */

/** `value: null` renders `Not added`; `action` adds the `+ Add` pill (empty) or the edit icon (filled, always editable). */
export type DetailCell = { key: ProfileField | "pin"; label: string; value: string | null; action: FieldAction | null };
export type DetailsView = { cells: DetailCell[]; address: string | null };

const label = <K extends string>(labels: Record<K, string>, value: string | null): string | null =>
  value === null ? null : ((labels as Record<string, string>)[value] ?? clean(value));

/** Always read-only: `9m accuracy`, `Shared gate` for a joined Main Gate doctor, or `Not added`. */
const pinCell = (accuracy: number, sharedGate = false): DetailCell => ({
  key: "pin",
  label: "GPS Pin",
  value: sharedGate ? "Shared gate" : Number.isFinite(accuracy) && accuracy > 0 ? `${Math.round(accuracy)}m accuracy` : null,
  action: null,
});

const fieldCell = (key: ProfileField, cellLabel: string, raw: string | null, shown: string | null, canEdit: boolean): DetailCell => ({
  key,
  label: cellLabel,
  value: shown,
  action: fieldAction(key, raw, canEdit),
});

/** Clinic tier, OPD window, gender, medical reg. no. and the GPS pin, always all five (pin mode / dispensing live in the hero). */
export function doctorDetails(doctor: DirectoryDoctor, canEdit = false): DetailsView {
  return {
    cells: [
      fieldCell("category", "Clinic Tier", doctor.category, doctor.category ? CLINIC_TIER_FULL_LABEL[doctor.category] : null, canEdit),
      fieldCell("opd_window", "OPD Window", doctor.opdWindow, label<OpdWindow>(OPD_LABEL, doctor.opdWindow), canEdit),
      fieldCell("gender", "Gender", doctor.gender, label<DoctorGender>(GENDER_LABEL, doctor.gender), canEdit),
      fieldCell("medical_reg_number", "Medical Reg. No.", doctor.medicalRegNumber, clean(doctor.medicalRegNumber), canEdit),
      pinCell(doctor.pinAccuracyMeters, doctor.sharedFacilityId !== null),
    ],
    address: clean(doctor.address),
  };
}

/** Drug license no. and the GPS pin, always both (customer status and owner live in the hero). */
export function chemistDetails(chemist: DirectoryChemist, canEdit = false): DetailsView {
  return {
    cells: [
      fieldCell("drug_license_number", "Drug License No.", chemist.drugLicenseNumber, clean(chemist.drugLicenseNumber), canEdit),
      pinCell(chemist.pinAccuracyMeters),
    ],
    address: clean(chemist.address),
  };
}

/* -------------------------------------------------------------------------- */
/* Linked entities                                                            */
/* -------------------------------------------------------------------------- */

/** PRIMARY -> SECONDARY -> TERRITORY; an ACTIVE link before a pending one; then nearest, then A -> Z. */
export function orderLinked<T>(items: readonly LinkedPartner<T>[]): LinkedPartner<T>[] {
  const pending = (item: LinkedPartner<T>) => (item.link.status === "PENDING_APPROVAL" ? 1 : 0);
  return [...items].sort(
    (a, b) =>
      linkTierRank(a.link.tier) - linkTierRank(b.link.tier) ||
      pending(a) - pending(b) ||
      a.link.distanceMeters - b.link.distanceMeters ||
      a.link.partnerName.localeCompare(b.link.partnerName, "en", { sensitivity: "base" }),
  );
}

export const DISPENSING_EMPTY_COPY = "Dispensing doctor — dispenses medicines directly.";
export const NO_CHEMIST_LINKED_COPY = "No chemist linked yet.";
export const LINK_AFTER_APPROVAL_COPY = "You can link a chemist once your ASM approves this doctor.";

/**
 * Doctor profile, "Linked Chemists" with nothing linked. The copy follows the stored Dispensing answer only: a
 * non-dispensing doctor with no chemists is never called dispensing. `+ Link` is offered when ACTIVE (dispensing or not);
 * before approval the MR is told when linking opens.
 */
export function linkedChemistsEmptyState(doctor: Pick<DirectoryDoctor, "isDispensing" | "status">): { message: string; hint: string | null } {
  return {
    message: doctor.isDispensing ? DISPENSING_EMPTY_COPY : NO_CHEMIST_LINKED_COPY,
    hint: doctor.status === "PENDING_APPROVAL" ? LINK_AFTER_APPROVAL_COPY : null,
  };
}

/** First linked entity is shown inline; the rest sit behind a `+N` toggle that expands them in place. */
export function splitLinked<T>(items: readonly T[]): { primary: T | null; extras: T[] } {
  const [primary = null, ...extras] = items;
  return { primary, extras };
}

export const extraChipLabel = (count: number): string => `+${count}`;

/** Distance badge on a linked row: `35m`; null for a legacy mirror link with no measured distance. */
export const linkDistanceLabel = (meters: number): string | null => (Number.isFinite(meters) && meters > 0 ? `${Math.round(meters)}m` : null);

/** Linked row subtitle (tier and distance are separate badges): `Cardiologist · Dev 4th Block` + `Awaiting ASM approval`. */
export function linkedRowSubtitle(link: Pick<TieredLink, "status">, parts: readonly (string | null)[]): string | null {
  return joinDot([...parts.map(clean), link.status === "PENDING_APPROVAL" ? "Awaiting ASM approval" : null]);
}

/** Plain-text summary of a link (accessibility labels and out-of-directory notes): `Primary · 35m · Indiranagar`. */
export function linkSubtitle(link: Pick<TieredLink, "tier" | "distanceMeters" | "status">, place: string | null): string {
  return (
    joinDot([LINK_TIER_LABEL[link.tier], linkDistanceLabel(link.distanceMeters), clean(place), link.status === "PENDING_APPROVAL" ? "Awaiting ASM approval" : null]) ?? ""
  );
}
