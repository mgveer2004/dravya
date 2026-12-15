import { z } from "zod";
import { ChemistAuditExecutionSchema } from "./chemist-audit.ts";
import {
  DeviationStatusSchema,
  DevicePlatformSchema,
  JointVisitStatusSchema,
  StopOriginSchema,
  TargetTypeSchema,
} from "./enums.ts";
import { CursorPaginationQuerySchema } from "./pagination.ts";
import { ROUTE_LIST_MAX_RANGE_DAYS, ROUTE_MAX_TARGETS_PER_STOP } from "./routes.ts";
import { DidNotMeetDetailsSchema, DoctorVisitExecutionSchema } from "./visit-execution.ts";

/** Step 4.5 execution forms (doctor visit, Did Not Meet details, chemist audit) are part of the visit contract. */
export * from "./chemist-audit.ts";
export * from "./visit-execution.ts";

/**
 * Visit execution, on-route ad-hoc stops, joint-visit bell cards and End Route (Step 3D, drizzle/0001 + 0011).
 *
 * - A visit is the single closing record of one route stop target. `total_visit_count` is never client-supplied:
 *   the `visits_increment_visit_count` trigger adds 1 only for a met ON_SITE / SUBMITTED_VIA_WATERMARK visit
 *   (planned / ASM_MID_DAY at insert; MR_AD_HOC only when the ASM approves it before 9:30 PM IST).
 *   DID_NOT_MEET, MR_DIVERTED, LEFT_WITHOUT_SUBMIT and EOD_AUTO_DIVERT never increment it.
 * - `recorded_at`, `sync_lag_seconds`, the deviation state, the joint-card pin / window / status and the ASM
 *   distance are all server-derived; none of them appears in a request schema.
 *
 * Every object is strict: unknown keys (mr_user_id, recorded_at, sync_lag_seconds, deviation_status,
 * counts_toward_kpi, approved_by, total_visit_count, asm_distance_meters, pin_*, window_*, …) → 400.
 */

/* -------------------------------------------------------------------------- */
/* Constants & primitives                                                     */
/* -------------------------------------------------------------------------- */

/** Accuracy bar for Sniper Ping / watermark proof (system_settings.gps_accuracy_max_m default). */
export const GPS_ACCURACY_MAX_METERS = 20;
/** Joint-visit answer window (system_settings.joint_visit_window_min default). */
export const JOINT_VISIT_WINDOW_MINUTES = 30;
/** Max ASM distance from the card pin for a stamp (system_settings.joint_visit_radius_m default). */
export const JOINT_VISIT_RADIUS_METERS = 250;
/** The database rejects a device timestamp further ahead of the server clock than this (OCCURRED_AT_IN_FUTURE). */
export const DEVICE_CLOCK_SKEW_MAX_SECONDS = 300;

export const LatitudeSchema = z.number().min(-90).max(90);
export const LongitudeSchema = z.number().min(-180).max(180);
/** Device timestamp with an explicit offset (e.g. 2026-12-01T10:15:30.000Z or …+05:30). */
export const IsoInstantSchema = z.iso.datetime({ offset: true });

/** A raw GNSS fix. `accuracy_meters` is the horizontal accuracy radius reported by the OS. */
export const GpsFixSchema = z.strictObject({
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  accuracy_meters: z.number().min(0).max(100_000),
});
export type GpsFix = z.output<typeof GpsFixSchema>;

const noteSchema = (max: number) => z.string().trim().min(1).max(max);

/* -------------------------------------------------------------------------- */
/* Visit outcome                                                              */
/* -------------------------------------------------------------------------- */

/** visits.status (CHECK visits_status_domain). */
export const VISIT_OUTCOME_STATUSES = [
  "ON_SITE",
  "SUBMITTED_VIA_WATERMARK",
  "DID_NOT_MEET",
  "MR_DIVERTED",
  "LEFT_WITHOUT_SUBMIT",
  "EOD_AUTO_DIVERT",
] as const;
export const VisitOutcomeStatusSchema = z.enum(VISIT_OUTCOME_STATUSES);
export type VisitOutcomeStatus = z.infer<typeof VisitOutcomeStatusSchema>;

/** Outcomes an MR submits through VISIT_SUBMISSION. */
export const VISIT_SUBMISSION_STATUSES = ["ON_SITE", "SUBMITTED_VIA_WATERMARK", "DID_NOT_MEET"] as const;
export const VisitSubmissionStatusSchema = z.enum(VISIT_SUBMISSION_STATUSES);
export type VisitSubmissionStatus = z.infer<typeof VisitSubmissionStatusSchema>;

/**
 * Sniper Ping fix: the doorstep GPS proof for ON_SITE (and, when sharp, DID_NOT_MEET). A weak fix (accuracy worse
 * than 20 m) is a legitimate input for SUBMITTED_VIA_WATERMARK / a watermarked DID_NOT_MEET, so the 20 m / 50 m
 * bars are enforced per status on VisitSubmissionPayloadSchema, not here.
 */
export const SniperFixSchema = z.strictObject({
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  accuracy_meters: z.number().min(0).max(100_000),
  /** Distance from the doctor / chemist pin measured on the device (the server recomputes it from the pin). */
  distance_meters: z.number().min(0).max(100_000).optional(),
});
export type SniperFix = z.output<typeof SniperFixSchema>;

/** Doorstep radius: a sharp Sniper Ping must be within this distance of the pin (system_settings.doorstep_radius_m). */
export const DOORSTEP_RADIUS_METERS = 50;

/** A sharp fix (accuracy <= 20 m) is authoritative: it decides ON_SITE or a hard block, never a watermark fallback. */
const isSharpSniper = (fix: SniperFix) => fix.accuracy_meters <= GPS_ACCURACY_MAX_METERS;
/** Sharp and inside the doorstep radius = clean doorstep proof. */
const isCleanSniper = (fix: SniperFix) =>
  isSharpSniper(fix) && fix.distance_meters !== undefined && fix.distance_meters <= DOORSTEP_RADIUS_METERS;

/** Watermark fix: the submit-time GPS proof for SUBMITTED_VIA_WATERMARK (and DID_NOT_MEET). */
export const WatermarkFixSchema = z.strictObject({
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  accuracy_meters: z.number().min(0).max(GPS_ACCURACY_MAX_METERS),
  captured_at: IsoInstantSchema,
});
export type WatermarkFix = z.output<typeof WatermarkFixSchema>;

/** The final option of every Section A question; stored as `selected_value: ["DID_NOT_GET_ANSWER"]`. */
export const DID_NOT_GET_ANSWER_OPTION = "DID_NOT_GET_ANSWER";
/** Section A has 5 questions per visit; all 5 unanswered hard-blocks a met submit (MR must pick Met = NO). */
export const SECTION_A_QUESTION_COUNT = 5;
/** 3 or 4 of 5 unanswered is allowed but flagged to the ASM as an "X/5 Unanswered" warning badge. */
export const UNANSWERED_WARNING_THRESHOLD = 3;

/** True when the MR marked the question "Did not get answer" (flag or the DID_NOT_GET_ANSWER option marker). */
export const isDidNotGetAnswer = (a: { is_did_not_get_answer?: boolean; selected_value?: readonly string[] }) =>
  a.is_did_not_get_answer === true || (a.selected_value?.includes(DID_NOT_GET_ANSWER_OPTION) ?? false);

/** One answered question of the frozen questionnaire snapshot (append-only questionnaire_response_items). */
export const QuestionAnswerInputSchema = z
  .strictObject({
    question_key: z.string().trim().min(1).max(100),
    /** Chosen option(s); stored as a JSON array. A free-text question sends [] and `value_text`. */
    selected_value: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
    value_text: z.string().trim().min(1).max(1000).optional(),
    /** "Did not get answer": equivalent to selected_value = ["DID_NOT_GET_ANSWER"]; carries no other answer. */
    is_did_not_get_answer: z.boolean().default(false),
    answered_at: IsoInstantSchema,
  })
  .refine((a) => isDidNotGetAnswer(a) || a.selected_value.length > 0 || a.value_text !== undefined, {
    path: ["selected_value"],
    message: "An answer needs a selected option or text",
  })
  .refine(
    (a) =>
      !isDidNotGetAnswer(a) ||
      (a.value_text === undefined &&
        (a.selected_value.length === 0 ||
          (a.selected_value.length === 1 && a.selected_value[0] === DID_NOT_GET_ANSWER_OPTION))),
    { path: ["selected_value"], message: "\"Did not get answer\" carries no other option or text" },
  );
export type QuestionAnswerInput = z.output<typeof QuestionAnswerInputSchema>;

/** How many Section A answers are "Did not get answer". */
export const countUnanswered = (answers: readonly Parameters<typeof isDidNotGetAnswer>[0][]) =>
  answers.filter(isDidNotGetAnswer).length;

/**
 * One Shelf Stock Check row (Section B, optional). The product comes from the CEO-managed `products` catalog;
 * the server derives doctor_id / chemist_id from the stop target and `occurred_at` from the visit envelope.
 */
export const StockCheckInputSchema = z.strictObject({
  product_id: z.uuid(),
  quantity: z.number().int().min(1).max(1_000_000),
});
export type StockCheckInput = z.output<typeof StockCheckInputSchema>;

/** Hard cap on one visit's Shelf Stock rows (keeps a sync item bounded). */
export const STOCK_CHECKS_MAX_PER_VISIT = 100;

/** Point-of-business scratchpad line stored in visits.pob_lines. */
export const PobLineInputSchema = z.strictObject({
  product_name: z.string().trim().min(1).max(120),
  quantity: z.number().int().min(1).max(100_000),
});
export type PobLineInput = z.output<typeof PobLineInputSchema>;

/**
 * VISIT_SUBMISSION sync payload (`occurred_at` of the envelope is the device finish time).
 *
 * - ON_SITE: met = true + Sniper Ping fix with accuracy <= 20 m and distance <= 50 m (both required).
 * - SUBMITTED_VIA_WATERMARK: met = true + watermark fix (accuracy <= 20 m). The Sniper Ping may be missing or
 *   weaker than 20 m; a sharp one (<= 20 m) more than 50 m from the pin always hard-blocks.
 * - DID_NOT_MEET: met = false + a required reason + GPS proof under the same rules (a watermark, or a clean
 *   Sniper Ping); no questionnaire answers.
 * - `stock_checks` (optional Section B) is accepted on a met visit and on DID_NOT_MEET alike.
 * - Section A "Did not get answer": all 5 of 5 unanswered is rejected (ALL_QUESTIONS_UNANSWERED).
 * - Optional Step 4.5 forms: `doctorVisitExecution`, `chemistAuditExecution`, `didNotMeetDetails`. A legacy
 *   payload that omits all three stays valid.
 */
export const VisitSubmissionPayloadSchema = z
  .strictObject({
    route_stop_target_id: z.uuid(),
    /** The frozen form (server UUID, or client-generated for an offline ad-hoc stop). */
    questionnaire_instance_id: z.uuid().optional(),
    status: VisitSubmissionStatusSchema,
    met: z.boolean(),
    did_not_meet_reason: noteSchema(500).optional(),
    arrived_at: IsoInstantSchema.optional(),
    dwell_completed_at: IsoInstantSchema.optional(),
    time_on_site_seconds: z.number().int().min(0).max(86_400).optional(),
    sniper_fix: SniperFixSchema.optional(),
    watermark_fix: WatermarkFixSchema.optional(),
    answers: z.array(QuestionAnswerInputSchema).max(50).default([]),
    general_note: z.string().trim().min(1).max(2000).optional(),
    pob_lines: z.array(PobLineInputSchema).max(50).optional(),
    stock_checks: z.array(StockCheckInputSchema).max(STOCK_CHECKS_MAX_PER_VISIT).optional(),
    /** Met doctor form. Omitted on legacy visits and on chemist / Did Not Meet submits. */
    doctorVisitExecution: DoctorVisitExecutionSchema.optional(),
    /** Met chemist audit. Omitted on legacy visits and on doctor / Did Not Meet submits. */
    chemistAuditExecution: ChemistAuditExecutionSchema.optional(),
    /** Did Not Meet details. Omitted on legacy visits and on met submits. */
    didNotMeetDetails: DidNotMeetDetailsSchema.optional(),
    /**
     * True when any GPS fix captured for this visit (watermark, Sniper Ping, submit-time) came from a mock-location
     * provider. The server quarantines the visit silently; omitted means no mocked fix was seen.
     */
    gpsMocked: z.boolean().optional(),
  })
  .refine((v) => (v.status === "DID_NOT_MEET" ? v.met === false : v.met === true), {
    path: ["met"],
    message: "met must be true for ON_SITE / SUBMITTED_VIA_WATERMARK and false for DID_NOT_MEET",
  })
  .refine((v) => v.status !== "DID_NOT_MEET" || v.did_not_meet_reason !== undefined, {
    path: ["did_not_meet_reason"],
    message: "DID_NOT_MEET requires a reason",
  })
  .refine((v) => v.status === "DID_NOT_MEET" || v.did_not_meet_reason === undefined, {
    path: ["did_not_meet_reason"],
    message: "Only DID_NOT_MEET carries a reason",
  })
  // GPS proof. ON_SITE alone is held to the Sniper bars; a watermark submit is held to the watermark bar.
  .refine((v) => v.status !== "ON_SITE" || v.sniper_fix !== undefined, {
    path: ["sniper_fix"],
    message: "ON_SITE requires the Sniper Ping fix",
  })
  .refine((v) => v.status !== "ON_SITE" || v.sniper_fix === undefined || isSharpSniper(v.sniper_fix), {
    path: ["sniper_fix", "accuracy_meters"],
    message: `ON_SITE requires a Sniper Ping accuracy of ${GPS_ACCURACY_MAX_METERS} m or better`,
  })
  .refine((v) => v.status !== "ON_SITE" || v.sniper_fix === undefined || v.sniper_fix.distance_meters !== undefined, {
    path: ["sniper_fix", "distance_meters"],
    message: "ON_SITE requires the Sniper Ping distance to the pin",
  })
  .refine(
    (v) => v.status !== "ON_SITE" || v.sniper_fix?.distance_meters === undefined || v.sniper_fix.distance_meters <= DOORSTEP_RADIUS_METERS,
    { path: ["sniper_fix", "distance_meters"], message: `ON_SITE requires the Sniper Ping within ${DOORSTEP_RADIUS_METERS} m of the pin` },
  )
  .refine((v) => v.status !== "SUBMITTED_VIA_WATERMARK" || v.watermark_fix !== undefined, {
    path: ["watermark_fix"],
    message: "SUBMITTED_VIA_WATERMARK requires the watermark fix",
  })
  .refine(
    (v) =>
      v.status !== "DID_NOT_MEET" ||
      v.watermark_fix !== undefined ||
      (v.sniper_fix !== undefined && isCleanSniper(v.sniper_fix)),
    {
      path: ["watermark_fix"],
      message: `DID_NOT_MEET requires GPS proof: a watermark (accuracy <= ${GPS_ACCURACY_MAX_METERS} m) or a Sniper Ping within ${DOORSTEP_RADIUS_METERS} m`,
    },
  )
  // A sharp Sniper Ping far from the pin hard-blocks every status, even when a valid watermark exists.
  .refine(
    (v) =>
      v.sniper_fix === undefined ||
      !isSharpSniper(v.sniper_fix) ||
      v.sniper_fix.distance_meters === undefined ||
      v.sniper_fix.distance_meters <= DOORSTEP_RADIUS_METERS,
    {
      path: ["sniper_fix", "distance_meters"],
      message: `SNIPER_TOO_FAR: a sharp Sniper Ping more than ${DOORSTEP_RADIUS_METERS} m from the pin blocks the submit`,
    },
  )
  .refine((v) => v.status !== "DID_NOT_MEET" || (v.answers.length === 0 && v.general_note === undefined), {
    path: ["answers"],
    message: "DID_NOT_MEET carries no questionnaire answers or note",
  })
  .refine((v) => new Set(v.answers.map((a) => a.question_key)).size === v.answers.length, {
    path: ["answers"],
    message: "A question can be answered only once",
  })
  .refine((v) => countUnanswered(v.answers) < SECTION_A_QUESTION_COUNT, {
    path: ["answers"],
    message: "ALL_QUESTIONS_UNANSWERED: mark the visit Met = NO instead of answering \"Did not get answer\" to all 5",
  })
  .refine(
    (v) => v.stock_checks === undefined || new Set(v.stock_checks.map((s) => s.product_id)).size === v.stock_checks.length,
    { path: ["stock_checks"], message: "A product can appear only once in the shelf stock check" },
  );
export type VisitSubmissionPayload = z.output<typeof VisitSubmissionPayloadSchema>;

/** MR_DIVERTED: the MR skips the stop target with a reason. Never increments total_visit_count. */
export const MrDivertedPayloadSchema = z.strictObject({
  route_stop_target_id: z.uuid(),
  divert_reason: noteSchema(500),
});
export type MrDivertedPayload = z.output<typeof MrDivertedPayloadSchema>;

/**
 * LEFT_WITHOUT_SUBMIT: the MR left the geofence (> leave_radius_m) after arriving without submitting.
 * The server records the visit and raises the Red Alert to the manager subtree. Never increments the counter.
 */
export const LeftWithoutSubmitPayloadSchema = z.strictObject({
  route_stop_target_id: z.uuid(),
  arrived_at: IsoInstantSchema.optional(),
  /** Distance from the pin when the departure was detected. */
  distance_meters: z.number().min(0).max(100_000).optional(),
  departure_fix: GpsFixSchema.optional(),
});
export type LeftWithoutSubmitPayload = z.output<typeof LeftWithoutSubmitPayloadSchema>;

/**
 * YELLOW_ALERT: the MR stayed between 50 m and 250 m from the pin for 30 minutes without finishing the entity.
 * The visit stays open and the MR is not diverted. Rolls up to ASM / RBM / Senior Manager / CEO (field_alerts).
 */
export const YellowAlertPayloadSchema = z.strictObject({
  route_stop_target_id: z.uuid(),
  /** When the MR entered the gray zone (the start of the 30-minute clock). */
  gray_zone_started_at: IsoInstantSchema.optional(),
  /** Distance from the pin when the clock expired. */
  distance_meters: z.number().min(0).max(100_000).optional(),
  fix: GpsFixSchema.optional(),
});
export type YellowAlertPayload = z.output<typeof YellowAlertPayloadSchema>;

/** EOD_AUTO_DIVERT: a still-PLANNED target closed automatically at end of day. Never increments the counter. */
export const EodAutoDivertPayloadSchema = z.strictObject({
  route_stop_target_id: z.uuid(),
});
export type EodAutoDivertPayload = z.output<typeof EodAutoDivertPayloadSchema>;

/* -------------------------------------------------------------------------- */
/* On-route ad-hoc stops                                                      */
/* -------------------------------------------------------------------------- */

const routeIdParamsSchema = z.strictObject({ id: z.uuid() });

/** One ACTIVE doctor / chemist in the MR's currently assigned Areas. */
export const AdHocStopTargetInputSchema = z
  .strictObject({
    /** Client-generated route_stop_targets.id: an offline device references it in later visit items. */
    route_stop_target_id: z.uuid().optional(),
    target_type: TargetTypeSchema,
    doctor_id: z.uuid().optional(),
    chemist_id: z.uuid().optional(),
    is_linked_chemist: z.boolean().default(false),
    /** Client-generated form id when the MR built the form from the offline fallback template. */
    questionnaire_instance_id: z.uuid().optional(),
  })
  .refine(
    (t) =>
      t.target_type === "DOCTOR"
        ? t.doctor_id !== undefined && t.chemist_id === undefined
        : t.chemist_id !== undefined && t.doctor_id === undefined,
    { message: "A DOCTOR target needs doctor_id only; a CHEMIST target needs chemist_id only" },
  )
  .refine((t) => !t.is_linked_chemist || t.target_type === "CHEMIST", {
    message: "Only a CHEMIST target can be a linked chemist",
  });
export type AdHocStopTargetInput = z.output<typeof AdHocStopTargetInputSchema>;

/** `:id` of POST /api/routes/:id/ad-hoc-stops. */
export const AdHocStopParamsSchema = routeIdParamsSchema;
export type AdHocStopParams = z.output<typeof AdHocStopParamsSchema>;

/**
 * POST /api/routes/:id/ad-hoc-stops (MR, today's started route). Adds a MR_AD_HOC stop at the end of the route;
 * the database marks it UNAPPROVED_DEVIATION until the direct ASM decides before 9:30 PM IST, and only ACTIVE
 * doctors / chemists inside the MR's currently assigned Areas (not already on the route) are accepted.
 * `client_uuid` makes the creation idempotent (route_plan_stops.client_uuid).
 */
const hasDistinctSubjects = (targets: readonly AdHocStopTargetInput[]) => {
  const ids = targets.map((t) => t.doctor_id ?? t.chemist_id);
  return new Set(ids).size === ids.length;
};
const DISTINCT_SUBJECTS = { path: ["targets"], message: "A doctor or chemist can appear only once in a stop" };

export const CreateAdHocStopRequestSchema = z
  .strictObject({
    client_uuid: z.uuid(),
    targets: z.array(AdHocStopTargetInputSchema).min(1).max(ROUTE_MAX_TARGETS_PER_STOP),
  })
  .refine((s) => hasDistinctSubjects(s.targets), DISTINCT_SUBJECTS);
export type CreateAdHocStopRequest = z.output<typeof CreateAdHocStopRequestSchema>;

/**
 * AD_HOC_STOP_ADDED sync payload: the offline twin of POST /api/routes/:id/ad-hoc-stops. The item's
 * `client_uuid` is the stop's idempotency key (route_plan_stops.client_uuid); the stop and target ids are
 * generated on the device so visit items queued after it can reference them before the server has replied.
 * The server re-checks ACTIVE (never PENDING_APPROVAL), the MR's assigned Areas and "not already on the route".
 */
export const AdHocStopAddedPayloadSchema = z
  .strictObject({
    route_plan_id: z.uuid(),
    route_plan_stop_id: z.uuid(),
    targets: z.array(AdHocStopTargetInputSchema).min(1).max(ROUTE_MAX_TARGETS_PER_STOP),
  })
  .refine((s) => hasDistinctSubjects(s.targets), DISTINCT_SUBJECTS)
  .refine((s) => s.targets.every((t) => t.route_stop_target_id !== undefined), {
    path: ["targets"],
    message: "Every offline ad-hoc target needs its client-generated route_stop_target_id",
  })
  .refine((s) => new Set(s.targets.map((t) => t.route_stop_target_id)).size === s.targets.length, {
    path: ["targets"],
    message: "route_stop_target_id must be unique within a stop",
  });
export type AdHocStopAddedPayload = z.output<typeof AdHocStopAddedPayloadSchema>;

export const AdHocStopResponseSchema = z.strictObject({
  stop_id: z.uuid(),
  client_uuid: z.uuid(),
  route_plan_id: z.uuid(),
  sequence: z.number().int().min(1),
  origin: z.literal("MR_AD_HOC"),
  deviation_status: z.literal("UNAPPROVED_DEVIATION"),
  targets: z.array(
    z.strictObject({
      route_stop_target_id: z.uuid(),
      target_type: TargetTypeSchema,
      doctor_id: z.uuid().nullable(),
      chemist_id: z.uuid().nullable(),
      is_linked_chemist: z.boolean(),
      questionnaire_instance_id: z.uuid().nullable(),
    }),
  ),
});
export type AdHocStopResponse = z.output<typeof AdHocStopResponseSchema>;

/** `:id` of POST /api/visits/:id/ad-hoc-decision. */
export const AdHocDecisionParamsSchema = routeIdParamsSchema;
export type AdHocDecisionParams = z.output<typeof AdHocDecisionParamsSchema>;

/**
 * POST /api/visits/:id/ad-hoc-decision (direct ASM, only while the visit is UNAPPROVED_DEVIATION and before the
 * 9:30 PM IST invalidation job). APPROVED counts the visit (+1 total_visit_count when met); REJECTED never does.
 */
export const AdHocDecisionRequestSchema = z.strictObject({
  decision: z.enum(["APPROVED", "REJECTED"]),
});
export type AdHocDecisionRequest = z.output<typeof AdHocDecisionRequestSchema>;

export const AdHocDecisionResponseSchema = z.strictObject({
  visit_id: z.uuid(),
  deviation_status: DeviationStatusSchema,
  counts_toward_kpi: z.boolean(),
  decided_at: IsoInstantSchema,
});
export type AdHocDecisionResponse = z.output<typeof AdHocDecisionResponseSchema>;

/* -------------------------------------------------------------------------- */
/* End Route                                                                  */
/* -------------------------------------------------------------------------- */

/** `:id` of POST /api/routes/:id/end. */
export const EndRouteParamsSchema = routeIdParamsSchema;
export type EndRouteParams = z.output<typeof EndRouteParamsSchema>;

/** The MR's end-of-day note for the ASM: required on every manual End Route (the 11:30 PM IST auto-close has none). */
export const EOD_NOTE_MIN_LENGTH = 5;
export const EOD_NOTE_MAX_LENGTH = 2000;
export const EOD_NOTE_TOO_SHORT_MESSAGE = "Please write at least 5 characters about your day before ending your route.";

/** Trimmed before the length checks, so "   ab  " is too short. */
export const EodNoteSchema = z
  .string()
  .trim()
  .min(EOD_NOTE_MIN_LENGTH, EOD_NOTE_TOO_SHORT_MESSAGE)
  .max(EOD_NOTE_MAX_LENGTH, `Keep your day note under ${EOD_NOTE_MAX_LENGTH} characters.`);

/**
 * POST /api/routes/:id/end (MR). One-way: the database refuses to change `route_ended_at` once set.
 * `ended_at` is the device timestamp (defaults to the server time); a future value is rejected.
 */
export const EndRouteRequestSchema = z.strictObject({
  ended_at: IsoInstantSchema.optional(),
  eod_note: EodNoteSchema,
});
export type EndRouteRequest = z.output<typeof EndRouteRequestSchema>;

/**
 * ROUTE_ENDED sync payload: the offline twin of POST /api/routes/:id/end (`occurred_at` = the device End Route
 * time). Closes only still-PLANNED targets as EOD_AUTO_DIVERT (never a Red Alert) and stores `eod_note`.
 */
export const RouteEndedPayloadSchema = z.strictObject({
  route_plan_id: z.uuid(),
  eod_note: EodNoteSchema,
});
export type RouteEndedPayload = z.output<typeof RouteEndedPayloadSchema>;

/**
 * ROUTE_START sync payload: the offline twin of POST /api/routes/:id/start.
 * `started_at` is the device Start Route time. `start_fix` is the GPS reading captured with that tap when the
 * OS already has one; a cold GPS fix is omitted rather than invented. A replay against a route that is already
 * started is success.
 */
export const RouteStartPayloadSchema = z.strictObject({
  route_plan_id: z.uuid(),
  started_at: IsoInstantSchema,
  platform: DevicePlatformSchema,
  start_fix: GpsFixSchema.optional(),
});
export type RouteStartPayload = z.output<typeof RouteStartPayloadSchema>;

/** End-of-day counts over every target of the route (each target has exactly one closing outcome). */
export const EndRouteSummarySchema = z.strictObject({
  total_targets: z.number().int().min(0),
  /** ON_SITE + SUBMITTED_VIA_WATERMARK. */
  visited: z.number().int().min(0),
  did_not_meet: z.number().int().min(0),
  mr_diverted: z.number().int().min(0),
  left_without_submit: z.number().int().min(0),
  /** Targets closed by this End Route (or an earlier EOD_AUTO_DIVERT); never raises a Red Alert. */
  eod_auto_diverted: z.number().int().min(0),
  /** Ad-hoc visits (met) still waiting for the ASM decision before 9:30 PM IST. */
  ad_hoc_pending_approval: z.number().int().min(0),
});
export type EndRouteSummary = z.output<typeof EndRouteSummarySchema>;

export const EndRouteResponseSchema = z.strictObject({
  route_plan_id: z.uuid(),
  route_ended_at: IsoInstantSchema,
  /** Null only when the 11:30 PM IST auto-close ended the route before the MR did. */
  eod_note: z.string().nullable(),
  summary: EndRouteSummarySchema,
});
export type EndRouteResponse = z.output<typeof EndRouteResponseSchema>;

/* -------------------------------------------------------------------------- */
/* Joint-visit bell cards                                                     */
/* -------------------------------------------------------------------------- */

/** The ASM's GPS snapshot: taken inside the 30-minute window; accuracy / distance are verified server-side. */
export const JointVisitSnapshotSchema = z.strictObject({
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  accuracy_meters: z.number().min(0).max(100_000),
  captured_at: IsoInstantSchema,
});
export type JointVisitSnapshot = z.output<typeof JointVisitSnapshotSchema>;

/** Shared by POST /api/joint-visits/:id/respond and the JOINT_VISIT_ANSWER sync payload. */
export const jointVisitAnswerFields = {
  answer: z.enum(["YES", "NO"]),
  coaching_note: z.string().trim().min(1).max(2000).optional(),
  snapshot: JointVisitSnapshotSchema.optional(),
};

type JointAnswerShape = { answer: "YES" | "NO"; coaching_note?: string | undefined; snapshot?: unknown };
export const isCleanNoAnswer = (a: JointAnswerShape) =>
  a.answer !== "NO" || (a.coaching_note === undefined && a.snapshot === undefined);
export const isCompleteYesAnswer = (a: JointAnswerShape) =>
  a.answer !== "YES" || (a.coaching_note !== undefined && a.snapshot !== undefined);

/** `:id` of POST /api/joint-visits/:id/respond. */
export const JointVisitParamsSchema = routeIdParamsSchema;
export type JointVisitParams = z.output<typeof JointVisitParamsSchema>;

/**
 * POST /api/joint-visits/:id/respond (the card's ASM, PENDING card, inside the 30-minute window).
 * - NO locks the card immediately and carries no note or snapshot.
 * - YES requires the snapshot (inside the window, accuracy <= 20 m, distance to the card pin <= 250 m) and a
 *   non-blank coaching note. A failed GPS check leaves the card PENDING so the ASM can retry until it expires.
 * `client_uuid` is the idempotency key (joint_visit_cards.answer_client_uuid); `answered_at` the device time.
 */
export const JointVisitRespondRequestSchema = z
  .strictObject({
    client_uuid: z.uuid(),
    answered_at: IsoInstantSchema,
    ...jointVisitAnswerFields,
  })
  .refine(isCleanNoAnswer, {
    path: ["answer"],
    message: "A NO answer carries no coaching note or GPS snapshot",
  })
  .refine(isCompleteYesAnswer, {
    path: ["answer"],
    message: "A YES answer requires a coaching note and a GPS snapshot",
  });
export type JointVisitRespondRequest = z.output<typeof JointVisitRespondRequestSchema>;

export const JointVisitRespondResponseSchema = z.strictObject({
  id: z.uuid(),
  status: JointVisitStatusSchema,
  answered_at: IsoInstantSchema,
});
export type JointVisitRespondResponse = z.output<typeof JointVisitRespondResponseSchema>;

/** GET /api/joint-visits (ASM own cards; RBM / Senior Manager subtree; never CEO or MR). Keyset: (created_at, id). */
export const ListJointVisitsQuerySchema = z.strictObject({
  status: JointVisitStatusSchema.optional(),
  mrId: z.uuid().optional(),
  limit: CursorPaginationQuerySchema.shape.limit,
  cursor: CursorPaginationQuerySchema.shape.cursor,
  search: CursorPaginationQuerySchema.shape.search,
});
export type ListJointVisitsQuery = z.output<typeof ListJointVisitsQuerySchema>;

/** Explicit projection of a joint_visit_cards row (no answer_client_uuid or other internals). */
export const JointVisitCardSchema = z.strictObject({
  id: z.uuid(),
  route_plan_id: z.uuid(),
  route_plan_stop_id: z.uuid(),
  mr_user_id: z.uuid(),
  mr_name: z.string(),
  asm_user_id: z.uuid(),
  target_type: TargetTypeSchema,
  doctor_id: z.uuid().nullable(),
  chemist_id: z.uuid().nullable(),
  target_name: z.string(),
  pin_latitude: LatitudeSchema,
  pin_longitude: LongitudeSchema,
  window_started_at: IsoInstantSchema,
  window_expires_at: IsoInstantSchema,
  status: JointVisitStatusSchema,
  asm_distance_meters: z.number().nullable(),
  asm_accuracy_meters: z.number().nullable(),
  asm_captured_at: IsoInstantSchema.nullable(),
  coaching_note: z.string().nullable(),
  answered_at: IsoInstantSchema.nullable(),
  created_at: IsoInstantSchema,
});
export type JointVisitCard = z.output<typeof JointVisitCardSchema>;

export const JointVisitListResponseSchema = z.strictObject({
  items: z.array(JointVisitCardSchema),
  nextCursor: z.string().nullable(),
});
export type JointVisitListResponse = z.output<typeof JointVisitListResponseSchema>;

/* -------------------------------------------------------------------------- */
/* Visits listing                                                             */
/* -------------------------------------------------------------------------- */

const dateSchema = z.iso.date();

/**
 * GET /api/visits (subtree-scoped: an MR reads their own, managers their subtree). Keyset: (occurred_at, id) DESC.
 * `from` / `to` are IST dates (inclusive); the window cannot exceed the route-list range cap.
 */
export const ListVisitsQuerySchema = z
  .strictObject({
    mrId: z.uuid().optional(),
    asmId: z.uuid().optional(),
    doctorId: z.uuid().optional(),
    chemistId: z.uuid().optional(),
    status: VisitOutcomeStatusSchema.optional(),
    deviationStatus: DeviationStatusSchema.optional(),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    limit: CursorPaginationQuerySchema.shape.limit,
    cursor: CursorPaginationQuerySchema.shape.cursor,
    search: CursorPaginationQuerySchema.shape.search,
  })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, {
    path: ["to"],
    message: "`to` must not be before `from`",
  })
  .refine(
    (q) =>
      q.from === undefined ||
      q.to === undefined ||
      (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / 86_400_000 < ROUTE_LIST_MAX_RANGE_DAYS,
    { path: ["to"], message: `Range cannot exceed ${ROUTE_LIST_MAX_RANGE_DAYS} days` },
  );
export type ListVisitsQuery = z.output<typeof ListVisitsQuerySchema>;

/** One Shelf Stock row of a visit (Section B). */
export const VisitStockCheckSchema = z.strictObject({
  product_id: z.uuid(),
  product_name: z.string(),
  packaging: z.string(),
  quantity: z.number().int().min(1),
});
export type VisitStockCheck = z.output<typeof VisitStockCheckSchema>;

/** Explicit projection of a visits row (no client_uuid, GPS proof, approval metadata or pob_lines). */
export const VisitListItemSchema = z.strictObject({
  id: z.uuid(),
  mr_user_id: z.uuid(),
  mr_name: z.string(),
  route_plan_id: z.uuid(),
  route_plan_stop_id: z.uuid(),
  route_stop_target_id: z.uuid(),
  stop_origin: StopOriginSchema,
  target_type: TargetTypeSchema,
  doctor_id: z.uuid().nullable(),
  chemist_id: z.uuid().nullable(),
  target_name: z.string(),
  status: VisitOutcomeStatusSchema,
  met: z.boolean().nullable(),
  did_not_meet_reason: z.string().nullable(),
  divert_reason: z.string().nullable(),
  deviation_status: DeviationStatusSchema.nullable(),
  counts_toward_kpi: z.boolean(),
  time_on_site_seconds: z.number().int().nullable(),
  /** Section A answers marked "Did not get answer" (0-4 on a met visit); >= 3 shows the "X/5 Unanswered" badge. */
  unanswered_count: z.number().int().min(0).max(SECTION_A_QUESTION_COUNT),
  /** Section B shelf stock rows (empty when none were captured). */
  stock_checks: z.array(VisitStockCheckSchema),
  occurred_at: IsoInstantSchema,
  recorded_at: IsoInstantSchema,
  sync_lag_seconds: z.number().int().nullable(),
});
export type VisitListItem = z.output<typeof VisitListItemSchema>;

export const VisitListResponseSchema = z.strictObject({
  items: z.array(VisitListItemSchema),
  nextCursor: z.string().nullable(),
});
export type VisitListResponse = z.output<typeof VisitListResponseSchema>;
