import type { WritesDravya } from "./chemist-audit.ts";
import type { ShelfStockStatus } from "./execution-common.ts";
import type { NextStepAgreed, TimeSpent } from "./visit-execution.ts";

/**
 * Plain-English labels and text helpers behind the visit summaries (`visit-summaries.ts`). Pure and deterministic:
 * no Intl, no locale or clock, so the API and the phone print the same sentence for the same record.
 */

export const TIME_SPENT_PHRASES: Readonly<Record<TimeSpent, string>> = {
  UNDER_1_MIN: "under 1 min",
  ONE_TO_THREE_MIN: "1–3 min",
  THREE_TO_FIVE_MIN: "3–5 min",
  OVER_5_MIN: "over 5 min",
};

export const NEXT_STEP_LABELS: Readonly<Record<NextStepAgreed, string>> = {
  FOLLOW_UP_VISIT: "Follow-up visit",
  TRIAL_CHECK: "Trial check",
  SEND_WHATSAPP_MATERIAL: "Send WhatsApp material",
  CME_INVITE: "CME invite",
  NONE: "None",
};

/** Did Not Meet reason codes (DID_NOT_MEET_REASON_CODES plus the app's chemist BUSY_REFUSED). */
export const DID_NOT_MEET_REASON_LABELS: Readonly<Record<string, string>> = {
  DOCTOR_IN_SURGERY: "Doctor in surgery",
  ON_LEAVE: "On leave",
  CLINIC_CLOSED: "Clinic closed",
  EMERGENCY: "Emergency",
  MET_STAFF_ONLY: "Met staff or reception only",
  DOCTOR_REFUSED: "Doctor refused to meet",
  SHOP_CLOSED: "Shop closed",
  OWNER_AWAY: "Owner or pharmacist away",
  BUSY_REFUSED: "Busy or refused",
  OTHER: "Other",
};

export const SHELF_STOCK_STATUS_LABELS: Readonly<Record<ShelfStockStatus, string>> = {
  IN_STOCK: "In stock",
  LOW: "Low",
  OUT_OF_STOCK: "Out of stock",
  NEVER_STOCKED: "Never stocked",
};

/** How the chemist answered the prescription check, as the end of "Chemist ... <doctors>." */
export const WRITES_DRAVYA_PHRASES: Readonly<Record<WritesDravya, string>> = {
  REGULARLY: "sees Dravya prescriptions regularly from",
  SOMETIMES: "sees Dravya prescriptions sometimes from",
  NOT_SEEN: "has not seen Dravya prescriptions from",
  DONT_KNOW: "could not say about",
};

/** "A", "A and B", "A, B, and C". */
export function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

export const pluralUnits = (units: number): string => `${units} ${units === 1 ? "unit" : "units"}`;

/** Indian digit grouping without Intl: 1500 -> "1,500", 150000 -> "1,50,000". */
export function formatInr(amount: number): string {
  const digits = String(Math.round(Math.abs(amount)));
  const lastThree = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${amount < 0 ? "-" : ""}₹${rest ? `${rest},${lastThree}` : lastThree}`;
}

/** The reason in brackets after "Could not meet X": the code's label, the MR's note, or both. */
export function didNotMeetReasonText(code: string | null | undefined, note: string | null | undefined): string {
  const label = code ? DID_NOT_MEET_REASON_LABELS[code] : undefined;
  const text = note?.trim() || undefined;
  if (label && code !== "OTHER") return text ? `${label}: ${text}` : label;
  return text ?? label ?? "no reason given";
}
