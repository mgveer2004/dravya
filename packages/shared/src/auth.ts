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

export const LoginResponseSchema = z.strictObject({
  token: z.string(),
  expires_at: z.iso.datetime({ offset: true }),
  user: SafeUserSchema,
});
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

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
] as const;
export const AuthErrorCodeSchema = z.enum(AUTH_ERROR_CODES);
export type AuthErrorCode = z.infer<typeof AuthErrorCodeSchema>;
