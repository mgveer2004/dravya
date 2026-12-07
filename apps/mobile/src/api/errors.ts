import { z } from "zod";

/** apps/api error envelope: `{ error: { code, details? } }` (centralized Express error handler). */
export const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string().min(1).max(64),
    details: z.unknown().optional(),
  }),
});

/** Codes that mean the account itself is gone: permanent local wipe (kill-switch). */
export const ACCOUNT_TERMINATED_CODES = ["USER_SUSPENDED", "USER_EXITED"] as const;
export type AccountTerminatedCode = (typeof ACCOUNT_TERMINATED_CODES)[number];

export function isAccountTerminatedCode(code: string | undefined): code is AccountTerminatedCode {
  return code !== undefined && (ACCOUNT_TERMINATED_CODES as readonly string[]).includes(code);
}

/** 401 codes a token refresh can cure (the refresh re-reads role and status from the database). */
export const REFRESHABLE_401_CODES: ReadonlySet<string> = new Set(["TOKEN_EXPIRED", "UNAUTHORIZED", "ROLE_MISMATCH"]);

/** An HTTP error response from apps/api. Only status and machine-readable code are exposed. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, details?: unknown) {
    super(`API ${status} ${code}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** The request never produced an HTTP response (offline, DNS, TLS, timeout). Never wipes or signs out. */
export class NetworkError extends Error {
  readonly timedOut: boolean;

  constructor(timedOut: boolean) {
    super(timedOut ? "Request timed out" : "Network request failed");
    this.name = "NetworkError";
    this.timedOut = timedOut;
  }
}

/** The account was suspended or exited; the device session has already been wiped. */
export class AccountSuspendedError extends Error {
  readonly code: AccountTerminatedCode;

  constructor(code: AccountTerminatedCode) {
    super(code);
    this.name = "AccountSuspendedError";
    this.code = code;
  }
}

/** The refresh token was rejected (expired, revoked, or reused); the user must sign in again. */
export class SessionExpiredError extends Error {
  constructor() {
    super("SESSION_EXPIRED");
    this.name = "SessionExpiredError";
  }
}

/** The response did not match the shared @dravya/shared contract. */
export class ResponseContractError extends Error {
  constructor(path: string) {
    super(`Unexpected response shape from ${path}`);
    this.name = "ResponseContractError";
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
}
