import { ApiError, NetworkError } from "../../api/errors";

const MESSAGES: Record<string, string> = {
  DUPLICATE_DOCTOR_IN_MICRO_AREA: "A doctor with this name and facility already exists in this Micro-Area.",
  DUPLICATE_CHEMIST_IN_MICRO_AREA: "A chemist with this name already exists in this Micro-Area.",
  DUPLICATE_DRUG_LICENSE: "Another chemist already uses this drug license number.",
  MICRO_AREA_NOT_FOUND: "That Micro-Area is not in your territory any more. Reopen this screen and choose again.",
  LINKED_DOCTOR_NOT_FOUND: "A doctor you picked is no longer available. Remove it and try again.",
  LINKED_CHEMIST_NOT_FOUND: "A chemist you picked is no longer available. Remove it and try again.",
  LINK_TARGET_NOT_ACTIVE: "Only approved doctors and chemists can be linked. Remove the pending one and try again.",
  LINK_AREA_MISMATCH: "Links must stay inside your assigned Area.",
  LINK_OUT_OF_RANGE: "A linked doctor or chemist is more than 200m away. Every link tier must be within 200m.",
  LINK_PIN_MISSING: "A linked doctor or chemist has no saved pin yet.",
  PRIMARY_CHEMIST_ALREADY_SET: "That doctor already has a Primary chemist. Choose Secondary or Territory instead.",
  DISPENSING_DOCTOR_HAS_NO_CHEMISTS: "A dispensing doctor has no linked chemists.",
  PIN_OUTSIDE_FINETUNE_RADIUS: "The pin must be your live GPS fix. Tap Re-lock Live GPS at the entrance and try again.",
  FACILITY_NOT_FOUND: "That hospital is no longer available. Pick it again or add a new Main Gate.",
  FACILITY_NOT_MAIN_GATE: "Only a Main Gate hospital can be joined.",
  FACILITY_NOT_ACTIVE: "That hospital is not approved yet, so it cannot be joined.",
  FACILITY_NOT_JOINABLE: "That hospital cannot be joined. Pick another or add a new Main Gate.",
  FACILITY_MICRO_AREA_MISMATCH: "That hospital is in another Micro-Area.",
  CLIENT_UUID_CONFLICT: "This submission could not be matched. Please add it again.",
  VALIDATION_ERROR: "Some details were rejected. Check the fields and try again.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
};

/** The message for a known create error code (a queued submission's stored `last_error`), else null. */
export function describeCreateErrorCode(code: string): string | null {
  return Object.prototype.hasOwnProperty.call(MESSAGES, code) ? (MESSAGES[code] ?? null) : null;
}

/** Plain-language reason a create call failed (never exposes internals). */
export function describeCreateError(err: unknown): string {
  if (err instanceof NetworkError) return "No connection. Your entry is saved on this phone and will be sent automatically.";
  if (err instanceof ApiError) {
    return MESSAGES[err.code] ?? (err.status === 403 ? "You do not have permission to add this here." : "We could not save this right now. Please try again.");
  }
  return "We could not save this right now. Please try again.";
}
