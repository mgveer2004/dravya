/**
 * Employee DPDP Act 2023 shift-location notice. Bump the version whenever the notice text changes; every user is
 * then asked to acknowledge it again.
 *
 * TODO(stage-4/5): apps/api has no endpoint for an employee's own notice acknowledgement yet (GET /api/me `consent`
 * is the ledger of doctor / chemist consents the user captured, and the CONSENT_RECORD sync event requires a
 * doctor_id or chemist_id). Until one exists the acknowledgement is recorded in the encrypted on-device app_meta
 * table only; when the endpoint ships, send { notice_version, accepted_at } there and gate on the server value.
 */
export const DPDP_EMPLOYEE_NOTICE_VERSION = "2026-12-v1";

export type DpdpAcceptance = { user_id: string; notice_version: string; accepted_at: string };

export function isDpdpNoticeAccepted(
  acceptance: DpdpAcceptance | null,
  userId: string,
  currentVersion: string = DPDP_EMPLOYEE_NOTICE_VERSION,
): boolean {
  return acceptance !== null && acceptance.user_id === userId && acceptance.notice_version === currentVersion;
}
