import { CreateUserRequestSchema, type CreateUserRequest, type CreateUserResponse } from "@dravya/shared";
import { ApiError, NetworkError } from "../../api/errors";
import type { MyTerritoriesResponse } from "../../api/read-models";
import { asmZoneSummary, type AsmZoneArea } from "./asm-areas";

/**
 * Pure view-model for the ASM `Add MR` sheet (no React, unit-tested in Node): form validation against the shared
 * `CreateUserRequestSchema`, the vacant-Area picker, sequential Area assignment, and the one-time credentials text.
 */

export type AddMrFormInput = { fullName: string; phone: string; email: string };
export type AddMrField = keyof AddMrFormInput;
export type AddMrFormErrors = Partial<Record<AddMrField, string>>;
export type AddMrFormResult = { ok: true; body: CreateUserRequest } | { ok: false; errors: AddMrFormErrors };

const { full_name: FullNameSchema, email: EmailSchema, phone: PhoneSchema } = CreateUserRequestSchema.shape;

export const ADD_MR_NAME_MIN = 2;
export const ADD_MR_NAME_MAX = 120;

/**
 * Field-by-field check through the exact shared schemas, so the body the sheet sends is what POST /api/users accepts:
 * the name trimmed, the email trimmed and lowercased, and the mobile as `+91XXXXXXXXXX`.
 */
export function validateAddMrForm(input: AddMrFormInput): AddMrFormResult {
  const errors: AddMrFormErrors = {};

  const name = input.fullName.trim().replace(/\s+/g, " ");
  const fullName = FullNameSchema.safeParse(name);
  if (name.length < ADD_MR_NAME_MIN) errors.fullName = "Enter the MR's full name (at least 2 characters).";
  else if (name.length > ADD_MR_NAME_MAX) errors.fullName = "Keep the name to 120 characters or fewer.";
  else if (!fullName.success) errors.fullName = "Enter a valid full name.";

  const phone = PhoneSchema.safeParse(input.phone);
  if (!input.phone.trim()) errors.phone = "Enter the MR's mobile number.";
  else if (!phone.success) errors.phone = "Enter a valid 10-digit Indian mobile number (starts with 6, 7, 8 or 9).";

  const rawEmail = input.email.trim().toLowerCase();
  const email = EmailSchema.safeParse(rawEmail);
  if (!rawEmail) errors.email = "Enter the MR's email address.";
  else if (!email.success) errors.email = "Enter a valid email address.";

  if (!fullName.success || !phone.success || !email.success || Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, body: { full_name: fullName.data, email: email.data, phone: phone.data } };
}

/* -------------------------------------------------------------------------- */
/* Vacant Areas                                                               */
/* -------------------------------------------------------------------------- */

export type VacantArea = { id: string; code: string | null; name: string; zoneLabel: string; label: string };

/** `BLR-BTM-02 · BTM Layout`, or just the name when the code would repeat it. */
export function areaChipLabel(area: Pick<AsmZoneArea, "code" | "name">): string {
  return area.code ? `${area.code} · ${area.name}` : area.name;
}

/** Only truly vacant Areas (no active MR at all), in zone then name order. An occupied Area is never offered here. */
export function extractVacantAreas(territory: MyTerritoriesResponse | null): VacantArea[] {
  const zone = asmZoneSummary(territory);
  if (!zone) return [];
  return zone.groups.flatMap((group) =>
    group.areas
      .filter((area) => area.needsMr === true && area.mrId === null)
      .map((area) => ({ id: area.id, code: area.code, name: area.name, zoneLabel: group.zoneLabel, label: areaChipLabel(area) })),
  );
}

export type TerritoryNotice = "NO_AREAS" | "ALL_OCCUPIED" | null;

/** Why the Assign Territory section has no chips: an empty zone, or every Area already has an MR. */
export function vacantAreasNotice(territory: MyTerritoriesResponse | null): TerritoryNotice {
  const zone = asmZoneSummary(territory);
  if (!zone) return null;
  if (zone.totalAreas === 0) return "NO_AREAS";
  return extractVacantAreas(territory).length === 0 ? "ALL_OCCUPIED" : null;
}

export const ALL_OCCUPIED_NOTE = "All areas in your zone are currently assigned. You can add this MR now and assign or swap an area later.";
export const NO_AREAS_NOTE = "Your zone has no areas yet. You can add this MR now and assign an area later.";

/**
 * The selected Areas that are still vacant in a fresher territory read, so a stale cache can never turn "assign a vacant
 * Area" into a silent swap. Without a fresh read the selection is kept as is.
 */
export function partitionStillVacant(
  selected: readonly VacantArea[],
  fresh: MyTerritoriesResponse | null,
): { stillVacant: VacantArea[]; taken: VacantArea[] } {
  if (!fresh || fresh.role !== "ASM") return { stillVacant: [...selected], taken: [] };
  const vacantIds = new Set(extractVacantAreas(fresh).map((area) => area.id));
  return { stillVacant: selected.filter((area) => vacantIds.has(area.id)), taken: selected.filter((area) => !vacantIds.has(area.id)) };
}

export type AreaAssignmentFailure = { area: VacantArea; reason: string };
export type AreaAssignmentSummary = { assigned: VacantArea[]; failed: AreaAssignmentFailure[] };

/** One Area at a time, in order; a failure never stops the rest (the MR already exists by now). */
export async function assignAreasSequentially(
  areas: readonly VacantArea[],
  assign: (areaId: string) => Promise<unknown>,
  describe: (err: unknown) => string,
): Promise<AreaAssignmentSummary> {
  const summary: AreaAssignmentSummary = { assigned: [], failed: [] };
  for (const area of areas) {
    try {
      await assign(area.id);
      summary.assigned.push(area);
    } catch (err) {
      summary.failed.push({ area, reason: describe(err) });
    }
  }
  return summary;
}

/* -------------------------------------------------------------------------- */
/* Outcome + credentials                                                      */
/* -------------------------------------------------------------------------- */

export type AddMrOutcome = {
  /** CREDENTIALS: the welcome email was not sent and the one-time password is shown. */
  mode: "CREDENTIALS" | "EMAIL_SENT" | "EMAIL_NOT_SENT";
  mrId: string;
  fullName: string;
  email: string;
  employeeCode: string | null;
  /** What the MR types on the login screen: the employee code, else the email. */
  loginId: string;
  temporaryPassword: string | null;
  assignedAreas: string[];
  failedAreas: { label: string; reason: string }[];
};

export function buildAddMrOutcome(response: CreateUserResponse, assignments: AreaAssignmentSummary = { assigned: [], failed: [] }): AddMrOutcome {
  const { user, email_delivery: delivery } = response;
  const temporaryPassword = !delivery.sent && response.temporary_password ? response.temporary_password : null;
  return {
    mode: temporaryPassword ? "CREDENTIALS" : delivery.sent ? "EMAIL_SENT" : "EMAIL_NOT_SENT",
    mrId: user.id,
    fullName: user.full_name,
    email: user.email,
    employeeCode: user.employee_code,
    loginId: user.employee_code ?? user.email,
    temporaryPassword,
    assignedAreas: assignments.assigned.map((area) => area.label),
    failedAreas: assignments.failed.map(({ area, reason }) => ({ label: area.label, reason })),
  };
}

export const CREDENTIALS_NOTE = "Shown once because welcome email wasn't sent. Share safely — the MR must change this password on first login.";

export function emailSentNote(email: string): string {
  return `Welcome email sent to ${email} with login ID and temporary password.`;
}

/** Plain text for the system share sheet. Never called without a temporary password. */
export function formatMrCredentialsShareText(input: {
  fullName: string;
  employeeCode: string | null;
  email?: string;
  temporaryPassword: string;
  areas?: readonly string[];
}): string {
  const loginId = input.employeeCode ?? input.email ?? "";
  const lines = [
    "Dravya Healthcare · MR login",
    `Name: ${input.fullName.trim()}`,
    `Login ID: ${loginId}`,
    `Temporary password: ${input.temporaryPassword}`,
  ];
  const areas = (input.areas ?? []).filter((area) => area.trim().length > 0);
  if (areas.length > 0) lines.push(`${areas.length === 1 ? "Area" : "Areas"}: ${areas.join(", ")}`);
  lines.push("You will be asked to set a new password on first login.");
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

export type AddMrError = { message: string; field?: AddMrField };

export function describeAddMrError(err: unknown): AddMrError {
  if (err instanceof NetworkError) {
    return {
      message: err.timedOut
        ? "The connection timed out. Check your network and try again."
        : "No connection. Adding an MR needs internet, so connect and try again.",
    };
  }
  if (err instanceof ApiError) {
    if (err.code === "EMAIL_ALREADY_EXISTS") return { message: "An account with this email or mobile number already exists.", field: "email" };
    if (err.status === 400) return { message: "Check the name, mobile number and email, then try again." };
    if (err.status === 403) return { message: "You don't have permission to add MRs." };
    if (err.status === 429) return { message: "Too many attempts. Wait a minute and try again." };
  }
  return { message: "We couldn't add the MR. Please try again." };
}
