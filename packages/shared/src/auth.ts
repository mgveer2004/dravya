import { z } from "zod";
import { SafeUserSchema } from "./users.ts";

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/** New passwords: 8–128 characters with at least one letter and one number. */
export const NewPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH)
  .max(PASSWORD_MAX_LENGTH)
  .regex(/[A-Za-z]/, "Must contain a letter")
  .regex(/[0-9]/, "Must contain a number");

/** `identifier` is an email address or an employee code such as DHC26MRA001. */
export const LoginRequestSchema = z.strictObject({
  identifier: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.output<typeof LoginRequestSchema>;

/** Opaque rotating refresh credential (32 random bytes, base64url). */
export const RefreshTokenValueSchema = z.string().min(32).max(128);

export const LoginResponseSchema = z.strictObject({
  token: z.string(),
  expires_at: z.iso.datetime({ offset: true }),
  /**
   * Mobile only (no browser Origin on the request): the rotating refresh token travels in the body.
   * Web dashboard sessions receive it exclusively as an HttpOnly cookie and this field is absent.
   */
  refresh_token: RefreshTokenValueSchema.optional(),
  user: SafeUserSchema,
});
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

/**
 * Mobile submits `refresh_token` in the body; the web dashboard sends an empty body and the HttpOnly cookie.
 */
export const RefreshTokenRequestSchema = z.strictObject({
  refresh_token: RefreshTokenValueSchema.optional(),
});
export type RefreshTokenRequest = z.output<typeof RefreshTokenRequestSchema>;

export const RefreshTokenResponseSchema = z.strictObject({
  token: z.string(),
  expires_at: z.iso.datetime({ offset: true }),
  /** Mobile only; web receives the rotated token as a cookie. */
  refresh_token: RefreshTokenValueSchema.optional(),
});
export type RefreshTokenResponse = z.infer<typeof RefreshTokenResponseSchema>;

export const LogoutRequestSchema = RefreshTokenRequestSchema;
export type LogoutRequest = z.output<typeof LogoutRequestSchema>;

export const ChangePasswordRequestSchema = z
  .strictObject({
    current_password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
    new_password: NewPasswordSchema,
  })
  .refine((v) => v.new_password !== v.current_password, {
    message: "New password must differ from the current password",
    path: ["new_password"],
  });
export type ChangePasswordRequest = z.output<typeof ChangePasswordRequestSchema>;

export const MeResponseSchema = z.strictObject({
  user: SafeUserSchema,
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

/** Machine-readable error codes the auth layer returns alongside 401 / 403. */
export const AUTH_ERROR_CODES = [
  "UNAUTHORIZED",
  "INVALID_CREDENTIALS",
  "INVALID_CURRENT_PASSWORD",
  "TOKEN_EXPIRED",
  "USER_SUSPENDED",
  "USER_EXITED",
  "ROLE_MISMATCH",
  "PASSWORD_CHANGE_REQUIRED",
  "SUSPENDED_BY_HIGHER_AUTHORITY",
] as const;
export const AuthErrorCodeSchema = z.enum(AUTH_ERROR_CODES);
export type AuthErrorCode = z.infer<typeof AuthErrorCodeSchema>;
