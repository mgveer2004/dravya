import type {
  CategoryMovement,
  CompetitorIssue,
  DravyaCounterIssue,
  NextStepAgreed,
  SalesDriver,
  ShelfStockStatus,
  StockingInterest,
  TimeSpent,
  WritesDravya,
} from "@dravya/shared";

export const TIME_SPENT_OPTIONS: readonly { value: TimeSpent; label: string }[] = [
  { value: "UNDER_1_MIN", label: "Under 1 min" },
  { value: "ONE_TO_THREE_MIN", label: "1–3 min" },
  { value: "THREE_TO_FIVE_MIN", label: "3–5 min" },
  { value: "OVER_5_MIN", label: "Over 5 min" },
];

export const EVIDENCE_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 0, label: "0 · Cut short / Refused" },
  { value: 1, label: "1 · Received card or brochure only" },
  { value: 2, label: "2 · Engaged — asked dose, price, or data question" },
  { value: 3, label: "3 · Accepted samples for specific patient types" },
  { value: 4, label: "4 · Committed to a trial or shared WhatsApp" },
];

export const NEXT_STEP_OPTIONS: readonly { value: NextStepAgreed; label: string }[] = [
  { value: "FOLLOW_UP_VISIT", label: "Follow-up visit" },
  { value: "TRIAL_CHECK", label: "Trial check" },
  { value: "SEND_WHATSAPP_MATERIAL", label: "Send WhatsApp material" },
  { value: "CME_INVITE", label: "CME invite" },
  { value: "NONE", label: "None" },
];

export const SOURCE_TAG_OPTIONS = [
  { value: "SAW_MYSELF", label: "Saw it myself" },
  { value: "DOCTOR_SAID", label: "Doctor said" },
  { value: "CHEMIST_STAFF", label: "Chemist / Staff" },
  { value: "MY_IMPRESSION", label: "My impression" },
] as const;

export const SHELF_STATUS_OPTIONS: readonly { value: ShelfStockStatus; label: string }[] = [
  { value: "IN_STOCK", label: "In Stock" },
  { value: "LOW", label: "Low" },
  { value: "OUT_OF_STOCK", label: "Out" },
  { value: "NEVER_STOCKED", label: "Never" },
];

export const WRITES_DRAVYA_OPTIONS: readonly { value: WritesDravya; label: string }[] = [
  { value: "REGULARLY", label: "Regularly" },
  { value: "SOMETIMES", label: "Sometimes" },
  { value: "NOT_SEEN", label: "Not seen" },
  { value: "DONT_KNOW", label: "Don't know" },
];

export const COMPETITOR_ISSUE_OPTIONS: readonly { value: CompetitorIssue; label: string }[] = [
  { value: "NONE", label: "None" },
  { value: "STOCK_OUT", label: "Stock-out" },
  { value: "PRICE_HIKE", label: "Price hike" },
  { value: "SLOW_MOVING", label: "Slow moving" },
];

export const DRAVYA_ISSUE_OPTIONS: readonly { value: DravyaCounterIssue; label: string }[] = [
  { value: "NONE", label: "None" },
  { value: "DISTRIBUTOR_DELAY", label: "Supply delay" },
  { value: "SUBSTITUTION_REQUEST", label: "Substitution request" },
];

export const CATEGORY_MOVEMENT_OPTIONS: readonly { value: CategoryMovement; label: string }[] = [
  { value: "FAST_MOVING", label: "Fast-moving" },
  { value: "MODERATE", label: "Moderate" },
  { value: "SLOW", label: "Slow" },
  { value: "NO_DEMAND", label: "No demand" },
];

export const SALES_DRIVER_OPTIONS: readonly { value: SalesDriver; label: string }[] = [
  { value: "DOCTOR_RX", label: "Doctor Prescription" },
  { value: "CHEMIST_PUSH", label: "Chemist Push" },
  { value: "BOTH", label: "Both" },
];

export const STOCKING_INTEREST_OPTIONS: readonly { value: StockingInterest; label: string }[] = [
  { value: "READY_NOW", label: "Ready now" },
  { value: "IF_DOCTOR_PRESCRIBES", label: "If Doctor prescribes" },
  { value: "NEEDS_SCHEME", label: "Needs scheme" },
  { value: "NOT_INTERESTED", label: "Not interested" },
];

export const DISPUTE_REASON_OPTIONS = [
  "Summary doesn't match what I saw",
  "The tier should be different",
  "Prescribing status is wrong",
] as const;

/** Same shape as `DoctorAnswerSchema`'s WhatsApp check, so the field can light up before the payload is built. */
export const WHATSAPP_NUMBER_PATTERN = /^\+?[0-9][0-9 -]{5,17}[0-9]$/;
