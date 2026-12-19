import {
  CustomerStatusSchema,
  EntityTypeSchema,
  JointVisitStatusSchema,
  ProductSchema,
  RouteDayTypeSchema,
  RoutePlanStatusSchema,
  StopOriginSchema,
  TargetTypeSchema,
} from "@dravya/shared";
import { z } from "zod";

/**
 * Response contracts the mobile app reads but @dravya/shared does not export a response schema for (the API
 * builds these bodies inline). They are deliberately tolerant (`z.object`, unknown keys stripped, enum-like
 * status strings left open) so an additive backend change never blanks a cached screen, while every field the
 * app reads is still validated. Anything shared (reports, joint visits, products) is validated with the shared schema.
 */

const isoLike = z.string().min(1);

/* -------------------------------------------------------------------------- */
/* GET /api/routes?from=&to=                                                  */
/* -------------------------------------------------------------------------- */

export const RouteTargetSchema = z.object({
  id: z.uuid(),
  target_type: TargetTypeSchema,
  doctor_id: z.uuid().nullable(),
  chemist_id: z.uuid().nullable(),
  is_linked_chemist: z.boolean(),
  /** route_stop_targets.status: PLANNED, ON_SITE, SUBMITTED_VIA_WATERMARK, DID_NOT_MEET, MR_DIVERTED, ... */
  status: z.string(),
  name: z.string().nullable(),
  code: z.string().nullable(),
  facility_type: z.string().nullable(),
  clinic_name: z.string().nullable(),
  address: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  total_visit_count: z.number().nullable(),
  /** Territory labels and the chemist NEW / EXISTING badge. Optional so bundles cached before the API sent them still parse. */
  micro_area_name: z.string().nullable().optional(),
  area_name: z.string().nullable().optional(),
  /** Chemist targets only; null for doctors. */
  customer_status: z.string().nullable().optional(),
  /** The frozen Visit 1-9 form. Null until Start Route freezes it server-side (see edge cases in the Step 4.2 notes). */
  questionnaire: z
    .object({
      id: z.uuid(),
      visit_number: z.number().nullable(),
      source_type: z.string().nullable(),
      status: z.string().nullable(),
      questions: z.unknown(),
    })
    .nullable(),
});
export type RouteTarget = z.output<typeof RouteTargetSchema>;

export const RouteStopSchema = z.object({
  id: z.uuid(),
  sequence: z.number().int(),
  origin: StopOriginSchema,
  /** route_plan_stops.status: PLANNED, ARRIVED, COMPLETED, MR_DIVERTED, EOD_AUTO_DIVERT. */
  status: z.string(),
  deviation_status: z.string().nullable(),
  targets: z.array(RouteTargetSchema),
});
export type RouteStop = z.output<typeof RouteStopSchema>;

export const RoutePlanSchema = z.object({
  id: z.uuid(),
  mr: z.object({ id: z.uuid(), full_name: z.string().nullable(), employee_code: z.string().nullable() }),
  plan_date: z.iso.date(),
  day_type: RouteDayTypeSchema,
  status: RoutePlanStatusSchema,
  is_joint_visit_day: z.boolean().optional(),
  joint_visit_asm_user_id: z.uuid().nullable().optional(),
  route_started_at: isoLike.nullable(),
  navigation_started_at: isoLike.nullable(),
  route_ended_at: isoLike.nullable(),
  stops: z.array(RouteStopSchema),
});
export type RoutePlan = z.output<typeof RoutePlanSchema>;

export const RoutePlanListResponseSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  items: z.array(RoutePlanSchema),
  next_cursor: z.string().nullable(),
});
export type RoutePlanListResponse = z.output<typeof RoutePlanListResponseSchema>;

/* -------------------------------------------------------------------------- */
/* GET /api/my-territories                                                    */
/* -------------------------------------------------------------------------- */

const microAreaSchema = z.object({ id: z.uuid(), name: z.string() });
const regionSchema = z.object({ id: z.uuid(), code: z.string().nullable(), name: z.string().nullable() });

export const MrTerritoriesSchema = z.object({
  role: z.literal("MR"),
  areas: z.array(
    z.object({
      id: z.uuid(),
      code: z.string(),
      name: z.string(),
      region: regionSchema,
      assigned_at: isoLike,
      micro_areas: z.array(microAreaSchema),
    }),
  ),
});

export const AsmTerritoriesSchema = z.object({
  role: z.literal("ASM"),
  zones: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      region: regionSchema,
      areas: z.array(
        z.object({
          id: z.uuid(),
          code: z.string(),
          name: z.string(),
          micro_areas: z.array(microAreaSchema),
          mr: z.object({ id: z.uuid(), full_name: z.string(), employee_code: z.string().nullable() }).nullable(),
          needs_mr: z.boolean(),
        }),
      ),
    }),
  ),
});

export const MyTerritoriesResponseSchema = z.discriminatedUnion("role", [MrTerritoriesSchema, AsmTerritoriesSchema]);
export type MyTerritoriesResponse = z.output<typeof MyTerritoriesResponseSchema>;

/* -------------------------------------------------------------------------- */
/* GET /api/doctors/:id and GET /api/chemists/:id (territory + chemist NEW/EXISTING) */
/* -------------------------------------------------------------------------- */

const entityTerritorySchema = z.object({
  area: z.object({ id: z.uuid(), name: z.string().nullable() }).nullable(),
  micro_area: z.object({ id: z.uuid(), name: z.string().nullable() }),
});

export const DoctorDetailResponseSchema = z.object({
  doctor: z.object({ id: z.uuid(), territory: entityTerritorySchema }),
});
export const ChemistDetailResponseSchema = z.object({
  chemist: z.object({ id: z.uuid(), customer_status: CustomerStatusSchema, territory: entityTerritorySchema }),
});

/** What the route cards need about one planned doctor / chemist. */
export const EntityDetailSchema = z.object({
  area_name: z.string().nullable(),
  micro_area_name: z.string().nullable(),
  /** Chemists only: the NEW / EXISTING customer lifecycle badge. */
  customer_status: CustomerStatusSchema.nullable(),
});
export type EntityDetail = z.output<typeof EntityDetailSchema>;

/* -------------------------------------------------------------------------- */
/* GET /api/approvals, GET /api/notifications                                 */
/* -------------------------------------------------------------------------- */

export const ApprovalListResponseSchema = z.object({
  items: z.array(
    z.object({
      entity_type: EntityTypeSchema,
      id: z.uuid(),
      name: z.string(),
      status: z.string(),
      can_decide: z.boolean(),
      created_at: isoLike,
    }),
  ),
  next_cursor: z.string().nullable(),
});
export type ApprovalListResponse = z.output<typeof ApprovalListResponseSchema>;

export const NotificationItemSchema = z.object({
  id: z.uuid(),
  type: z.string(),
  title: z.string(),
  body: z.string(),
  read_at: isoLike.nullable(),
  created_at: isoLike,
});
export type NotificationItem = z.output<typeof NotificationItemSchema>;

export const NotificationListResponseSchema = z.object({
  items: z.array(NotificationItemSchema),
  next_cursor: z.string().nullable(),
  unread_count: z.number().int().nonnegative(),
});
export type NotificationListResponse = z.output<typeof NotificationListResponseSchema>;

export const MarkNotificationReadResponseSchema = z.object({ notification: NotificationItemSchema });

/* -------------------------------------------------------------------------- */
/* Encrypted cache payloads (cached_morning_prefetch / cached_home_snapshots) */
/* -------------------------------------------------------------------------- */

/**
 * The morning prefetch bundle. There is no single backend prefetch endpoint: the bundle is composed from
 * GET /api/routes (today's published plan with every stop target, including micro-area names and the chemist
 * NEW / EXISTING badge), GET /api/products and GET /api/my-territories.
 */
export const MorningPrefetchPayloadSchema = z.object({
  ist_date: z.iso.date(),
  route_plans: z.array(RoutePlanSchema),
  products: z.array(ProductSchema),
  territory: MrTerritoriesSchema.nullable(),
  /** Keyed by doctor_id / chemist_id, projected from the route targets. An entity with no territory labels is absent. */
  entity_details: z.record(z.string(), EntityDetailSchema),
});
export type MorningPrefetchPayload = z.output<typeof MorningPrefetchPayloadSchema>;

/**
 * MR_KPI snapshot: MET doctor + chemist visit logs from GET /api/me/performance, so Home's Month Visits is the same
 * number My Performance shows. Snapshots cached under the older route-target field names fail this schema and are
 * discarded instead of resurfacing a stale count.
 */
export const MrKpiSnapshotSchema = z.object({
  ist_date: z.iso.date(),
  today_met_visits: z.number().int().nonnegative(),
  month_met_visits: z.number().int().nonnegative(),
});
export type MrKpiSnapshot = z.output<typeof MrKpiSnapshotSchema>;

/**
 * Joint-visit bell card, projected for local storage. The server card also carries the ASM's GPS proof and the
 * private coaching note; those are dropped before anything touches the device cache or a screen.
 */
export const BellCardSchema = z.object({
  id: z.uuid(),
  mr_user_id: z.uuid(),
  mr_name: z.string(),
  target_type: TargetTypeSchema,
  target_name: z.string(),
  /** Best-effort lookup of the target's Micro-Area (the card itself only carries ids). */
  micro_area_name: z.string().nullable(),
  status: JointVisitStatusSchema,
  window_started_at: isoLike,
  window_expires_at: isoLike,
});
export type BellCard = z.output<typeof BellCardSchema>;

const SlimMrRowSchema = z.object({
  mr_id: z.uuid(),
  full_name: z.string(),
  employee_code: z.string().nullable(),
  assigned_area_count: z.number().int().nonnegative(),
  planned: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
});

const SlimRouteSchema = z.object({
  mr_id: z.uuid(),
  day_type: RouteDayTypeSchema,
  published: z.boolean(),
  route_started_at: isoLike.nullable(),
  route_ended_at: isoLike.nullable(),
  stop_total: z.number().int().nonnegative(),
  stop_completed: z.number().int().nonnegative(),
});
export type SlimRoute = z.output<typeof SlimRouteSchema>;

/** ASM_HOME snapshot: the inputs of buildAsmHome (pure), so offline and online render through the same code. */
export const AsmHomeSourceSchema = z.object({
  ist_date: z.iso.date(),
  team_today: z.object({
    planned: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    ad_hoc_pending: z.number().int().nonnegative(),
    mr_count: z.number().int().nonnegative(),
    mrs: z.array(SlimMrRowSchema),
    /** True when the roster exceeded one page (limit 100). */
    mrs_truncated: z.boolean(),
  }),
  team_mtd: z.object({ completed: z.number().int().nonnegative(), did_not_meet: z.number().int().nonnegative() }),
  /** Area names per MR id, from GET /api/my-territories. */
  mr_areas: z.record(z.string(), z.array(z.string())),
  routes_today: z.array(SlimRouteSchema),
  routes_truncated: z.boolean(),
  entity_approvals: z.object({ pending: z.number().int().nonnegative(), has_more: z.boolean() }),
  bell_cards: z.array(BellCardSchema),
});
export type AsmHomeSource = z.output<typeof AsmHomeSourceSchema>;

export const NotificationsSnapshotSchema = z.object({
  items: z.array(NotificationItemSchema),
  unread_count: z.number().int().nonnegative(),
  next_cursor: z.string().nullable(),
});
export type NotificationsSnapshot = z.output<typeof NotificationsSnapshotSchema>;

export const TerritorySnapshotSchema = MyTerritoriesResponseSchema;
export type TerritorySnapshot = MyTerritoriesResponse;
