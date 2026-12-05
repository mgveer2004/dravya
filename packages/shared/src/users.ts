import { z } from "zod";
import { CursorPaginationQuerySchema } from "./pagination.ts";
import { RoleSchema, UserStatusSchema, type Role } from "./enums.ts";

/**
 * Indian mobile numbers are stored canonically as +91 followed by 10 digits starting 6–9. The
 * pattern is in the regex subset shared by JavaScript and PostgreSQL AREs (users_phone_format).
 */
export const INDIAN_MOBILE_PATTERN = "^\\+91[6-9][0-9]{9}$";

/** Accepts `9876543210`, `09876543210`, `919876543210`, `+91 98765-43210`; emits `+919876543210`. */
export const IndianMobileSchema = z
  .string()
  .trim()
  .max(20)
  .transform((raw) => {
    const digits = raw.replace(/[\s-]/g, "");
    if (/^[6-9][0-9]{9}$/.test(digits)) return `+91${digits}`;
    if (/^0[6-9][0-9]{9}$/.test(digits)) return `+91${digits.slice(1)}`;
    if (/^91[6-9][0-9]{9}$/.test(digits)) return `+${digits}`;
    return digits;
  })
  .pipe(z.string().regex(new RegExp(INDIAN_MOBILE_PATTERN), "Must be a valid Indian mobile number"));

/** Each tier creates exactly the tier directly beneath it; MR creates nobody. */
export const CREATABLE_CHILD_ROLE = {
  CEO: "SENIOR_MANAGER",
  SENIOR_MANAGER: "RBM",
  RBM: "ASM",
  ASM: "MR",
  MR: null,
} as const satisfies Record<Role, Role | null>;

export const CreateUserRequestSchema = z.strictObject({
  full_name: z.string().trim().min(2).max(120),
  email: z.email().trim().toLowerCase().max(254),
  phone: IndianMobileSchema,
});
export type CreateUserRequest = z.output<typeof CreateUserRequestSchema>;

export const UpdateUserStatusRequestSchema = z.strictObject({
  status: UserStatusSchema,
});
export type UpdateUserStatusRequest = z.output<typeof UpdateUserStatusRequestSchema>;

export const UserIdParamsSchema = z.strictObject({
  id: z.uuid(),
});

export const ListUsersQuerySchema = CursorPaginationQuerySchema.extend({
  cursor: z.uuid().optional(),
});
export type ListUsersQuery = z.output<typeof ListUsersQuerySchema>;

/** The only user projection the API ever returns: no password_hash, push_token, or device data. */
export const SafeUserSchema = z.strictObject({
  id: z.uuid(),
  employee_code: z.string().nullable(),
  full_name: z.string(),
  email: z.string(),
  phone: z.string(),
  role: RoleSchema,
  status: UserStatusSchema,
  manager_id: z.uuid().nullable(),
  must_change_password: z.boolean(),
  created_at: z.iso.datetime({ offset: true }),
});
export type SafeUser = z.infer<typeof SafeUserSchema>;

export const EMAIL_DELIVERY_MODES = ["resend", "smtp", "dev_noop"] as const;
export const EmailDeliverySchema = z.strictObject({
  sent: z.boolean(),
  mode: z.enum(EMAIL_DELIVERY_MODES),
});
export type EmailDelivery = z.infer<typeof EmailDeliverySchema>;

export const CreateUserResponseSchema = z.strictObject({
  user: SafeUserSchema,
  /**
   * Present ONLY when the welcome email could not be delivered (`email_delivery.sent === false`); it is then the
   * sole way to hand the credential over. Shown exactly once; the server keeps only the scrypt hash.
   */
  temporary_password: z.string().optional(),
  email_delivery: EmailDeliverySchema,
});
export type CreateUserResponse = z.infer<typeof CreateUserResponseSchema>;

export const ListUsersResponseSchema = z.strictObject({
  items: z.array(SafeUserSchema),
  next_cursor: z.uuid().nullable(),
});
export type ListUsersResponse = z.infer<typeof ListUsersResponseSchema>;
