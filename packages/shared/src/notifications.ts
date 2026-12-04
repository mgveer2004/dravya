import { z } from "zod";
import { CursorPaginationQuerySchema } from "./pagination.ts";

/**
 * In-app notifications (public.notifications, drizzle/0009). Rows are written only by database
 * triggers / SECURITY DEFINER helpers and the month-end job; each user reads and marks read only
 * their own. Distinct from `notification_log` (Expo push dispatch).
 */
export const NOTIFICATION_TYPES = [
  "ENTITY_SUBMITTED",
  "ENTITY_APPROVED",
  "ENTITY_REJECTED",
  "ENTITY_PIN_REDROP_REQUESTED",
  "ENTITY_PIN_RESUBMITTED",
  "ENTITY_ASM_APPROVED",
  "DOCTOR_MATCH_ASM_ALERT",
  "DOCTOR_MATCH_REVIEW",
  "MONTHLY_ENTITY_ADDITIONS",
  "AD_HOC_STOP_PENDING",
] as const;
export const NotificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;

export const ListNotificationsQuerySchema = CursorPaginationQuerySchema.omit({ search: true }).extend({
  cursor: z.uuid().optional(),
  unread: z.enum(["true", "false"]).optional(),
});
export type ListNotificationsQuery = z.output<typeof ListNotificationsQuerySchema>;

export const NotificationIdParamsSchema = z.strictObject({ id: z.uuid() });

export const MarkNotificationReadRequestSchema = z.strictObject({});
export const ReadAllNotificationsRequestSchema = z.strictObject({});

/** `YYYY-MM`; omitted means the current Asia/Kolkata month. */
export const MonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Expected YYYY-MM");
export const MonthlyEntityAdditionsQuerySchema = z.strictObject({ month: MonthSchema.optional() });
export type MonthlyEntityAdditionsQuery = z.output<typeof MonthlyEntityAdditionsQuerySchema>;
