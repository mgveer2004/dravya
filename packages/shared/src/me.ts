import { z } from "zod";
import { ConsentTypeSchema, DevicePlatformSchema, RoleSchema, TargetTypeSchema, UserStatusSchema } from "./enums.ts";

/**
 * Step 3E user bootstrap: GET /api/me and POST /api/users/push-token.
 * The bootstrap payload is what the mobile app reads on every cold start (and after login) to decide
 * where to route: a benched MR (no assigned Areas) sees an empty-state instead of a route.
 */

/** Expo push tokens: `ExponentPushToken[...]` (current) or `ExpoPushToken[...]` (legacy). */
export const EXPO_PUSH_TOKEN_PATTERN = /^Expo(?:nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$/;

/** POST /api/users/push-token: the caller's own device only; the user id comes from the verified JWT. */
export const RegisterPushTokenRequestSchema = z.strictObject({
  push_token: z.string().trim().max(300).regex(EXPO_PUSH_TOKEN_PATTERN, "Must be an Expo push token"),
  device_platform: DevicePlatformSchema,
});
export type RegisterPushTokenRequest = z.output<typeof RegisterPushTokenRequestSchema>;

export const RegisterPushTokenResponseSchema = z.strictObject({
  registered: z.literal(true),
  device_platform: DevicePlatformSchema,
  updated_at: z.iso.datetime({ offset: true }),
});
export type RegisterPushTokenResponse = z.infer<typeof RegisterPushTokenResponseSchema>;

/** `GET /api/me` takes no input; unknown query keys are rejected like everywhere else. */
export const MeQuerySchema = z.strictObject({});

export const MeProfileSchema = z.strictObject({
  id: z.uuid(),
  employee_code: z.string().nullable(),
  full_name: z.string(),
  role: RoleSchema,
  status: UserStatusSchema,
});
export type MeProfile = z.infer<typeof MeProfileSchema>;

export const MeAreaSchema = z.strictObject({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  region_name: z.string().nullable(),
  zone_name: z.string().nullable(),
  assigned_at: z.iso.datetime({ offset: true }).nullable(),
});
export type MeArea = z.infer<typeof MeAreaSchema>;

/**
 * Territory the caller owns, by role: MR = actively assigned Areas, ASM = Zones (and their Areas),
 * RBM = Regions (and their Areas), SENIOR_MANAGER = States, CEO = everything (counts only, no lists).
 * `is_benched` is true only for an MR with zero assigned Areas.
 */
export const MeTerritorySchema = z.strictObject({
  scope: z.enum(["AREAS", "ZONES", "REGIONS", "STATES", "COMPANY"]),
  state_count: z.number().int().nonnegative(),
  region_count: z.number().int().nonnegative(),
  zone_count: z.number().int().nonnegative(),
  assigned_area_count: z.number().int().nonnegative(),
  is_benched: z.boolean(),
  /** MR only: the assigned Areas themselves (a handful). Empty for every other role. */
  areas: z.array(MeAreaSchema),
});
export type MeTerritory = z.infer<typeof MeTerritorySchema>;

/** The latest consent capture per type this user recorded in the field (DPDP ledger rows they wrote). */
export const MeConsentEntrySchema = z.strictObject({
  consent_type: ConsentTypeSchema,
  granted: z.boolean(),
  notice_version: z.string(),
  target_type: TargetTypeSchema,
  occurred_at: z.iso.datetime({ offset: true }),
});
export type MeConsentEntry = z.infer<typeof MeConsentEntrySchema>;

export const MeConsentSchema = z.strictObject({
  /** Most recent capture of any type, or null if this user has never captured one. */
  latest: MeConsentEntrySchema.nullable(),
  by_type: z.strictObject({
    DATA_PROCESSING: MeConsentEntrySchema.nullable(),
    WHATSAPP_MEDICAL_UPDATES: MeConsentEntrySchema.nullable(),
  }),
});
export type MeConsent = z.infer<typeof MeConsentSchema>;

export const MeBootstrapResponseSchema = z.strictObject({
  user: MeProfileSchema,
  territory: MeTerritorySchema,
  consent: MeConsentSchema,
  unread_notification_count: z.number().int().nonnegative(),
});
export type MeBootstrapResponse = z.infer<typeof MeBootstrapResponseSchema>;
