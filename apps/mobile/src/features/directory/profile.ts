import type { Role, StockHistoryItem } from "@dravya/shared";
import type { DirectoryChemist, DirectoryDoctor, TieredLink } from "./models";

export const TOTAL_VISIT_STAGES = 9;

export type VisitStage = { current: number; total: number; label: string; completed: number; isFinalStage: boolean };

/**
 * Progressive visit stage of a doctor / chemist: the questionnaire ladder runs Visit 1 -> Visit 9, and the stage shown is the
 * visit the MR is on next (`total_visit_count` completed visits + 1), capped at 9. `total_visit_count` is server-owned.
 */
export function visitStage(totalVisitCount: number): VisitStage {
  const completed = Math.max(0, Math.floor(totalVisitCount));
  const current = Math.min(completed + 1, TOTAL_VISIT_STAGES);
  return {
    current,
    total: TOTAL_VISIT_STAGES,
    label: `Visit ${current} of ${TOTAL_VISIT_STAGES}`,
    completed,
    isFinalStage: current === TOTAL_VISIT_STAGES,
  };
}

/** One linked partner on a profile: the tiered link, and the partner itself when it is in the loaded directory. */
export type LinkedPartner<T> = { link: TieredLink; partner: T | null };

/**
 * Chemists linked to one doctor, PRIMARY -> SECONDARY -> TERRITORY then nearest. A chemist that only carries the legacy
 * mirror (`linked_doctor_id`) is still listed, as PRIMARY.
 */
export function chemistsLinkedTo(doctor: DirectoryDoctor, chemists: readonly DirectoryChemist[]): LinkedPartner<DirectoryChemist>[] {
  const byId = new Map(chemists.map((chemist) => [chemist.id, chemist]));
  const listed = doctor.linkedChemists.map((link) => ({ link, partner: byId.get(link.partnerId) ?? null }));
  const seen = new Set(doctor.linkedChemists.map((link) => link.partnerId));
  const mirrorOnly = chemists
    .filter((chemist) => chemist.linkedDoctorId === doctor.id && !seen.has(chemist.id))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
    .map((chemist) => ({ link: mirrorLink(chemist.id, chemist.name, chemist.code), partner: chemist }));
  return [...listed, ...mirrorOnly];
}

/** Doctors one chemist serves (a chemist may be linked to many doctors), PRIMARY first. */
export function doctorsLinkedTo(chemist: DirectoryChemist, doctors: readonly DirectoryDoctor[]): LinkedPartner<DirectoryDoctor>[] {
  const byId = new Map(doctors.map((doctor) => [doctor.id, doctor]));
  const listed = chemist.linkedDoctors.map((link) => ({ link, partner: byId.get(link.partnerId) ?? null }));
  if (chemist.linkedDoctorId !== null && !chemist.linkedDoctors.some((link) => link.partnerId === chemist.linkedDoctorId)) {
    const doctor = byId.get(chemist.linkedDoctorId) ?? null;
    listed.push({ link: mirrorLink(chemist.linkedDoctorId, chemist.linkedDoctorName ?? doctor?.name ?? "Linked doctor", doctor?.code ?? null), partner: doctor });
  }
  return listed;
}

const mirrorLink = (partnerId: string, partnerName: string, partnerCode: string | null): TieredLink => ({
  linkId: `mirror:${partnerId}`,
  partnerId,
  partnerName,
  partnerCode,
  tier: "PRIMARY",
  distanceMeters: 0,
  status: "ACTIVE",
});

/**
 * Rule 2A, plus legacy data: a doctor flagged dispensing, or one with no (non-rejected) linked chemist at all, dispenses
 * from the clinic, so its profile carries the shelf-stock history (the same test the visit sync applies).
 */
export const isDispensing = (doctor: DirectoryDoctor, chemists: readonly DirectoryChemist[]): boolean =>
  doctor.isDispensing || chemistsLinkedTo(doctor, chemists).length === 0;

/** `12 Nov 2026` in IST (falls back to the ISO date when Intl time zones are unavailable). */
export function formatStockDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }).format(date);
  } catch {
    return iso.slice(0, 10);
  }
}

/** Mirrors the API allow-list on GET /api/{doctors,chemists}/:id/stock-history; an MR gets 403 there by design. */
const STOCK_HISTORY_READERS: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER", "CEO"];

export const canReadStockHistory = (role: Role | null | undefined): boolean => role != null && STOCK_HISTORY_READERS.includes(role);

export type StockHistoryRow = { id: string; product: string; packaging: string; quantity: number; date: string };

export const toStockRows = (items: readonly StockHistoryItem[]): StockHistoryRow[] =>
  items.map((item) => ({
    id: item.id,
    product: item.product_name,
    packaging: item.packaging,
    quantity: item.quantity,
    date: formatStockDate(item.occurred_at),
  }));
