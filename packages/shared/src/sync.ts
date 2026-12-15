import { z } from "zod";
import { ConsentTypeSchema, TargetTypeSchema } from "./enums.ts";
import { LocationPingPayloadSchema } from "./live-map.ts";
import {
  AdHocStopAddedPayloadSchema,
  EodAutoDivertPayloadSchema,
  IsoInstantSchema,
  LeftWithoutSubmitPayloadSchema,
  MrDivertedPayloadSchema,
  RouteEndedPayloadSchema,
  RouteStartPayloadSchema,
  VisitSubmissionPayloadSchema,
  YellowAlertPayloadSchema,
  isCleanNoAnswer,
  isCompleteYesAnswer,
  jointVisitAnswerFields,
} from "./visits.ts";

/**
 * Unified offline sync batch: POST /api/sync/batch (Step 3D, drizzle/0001 + 0011).
 *
 * Every mobile offline write travels as one item of this batch, keyed by a client-generated `client_uuid`:
 * the database deduplicates on UNIQUE(client_uuid) (visits, location_pings, field_alerts, consent_records,
 * route_plan_stops, joint_visit_cards.answer_client_uuid), so a replay returns ACCEPTED without double-counting
 * KPIs or `total_visit_count`.
 *
 * - At most SYNC_BATCH_MAX_ITEMS (100) items; `client_uuid` is unique inside a batch.
 * - `occurred_at` is the device GNSS / action time. The server stamps `recorded_at` and `sync_lag_seconds` itself
 *   (never accepted from the client) and rejects a timestamp > 5 minutes in the future (OCCURRED_AT_IN_FUTURE).
 * - The MR (or, for JOINT_VISIT_ANSWER, the ASM) is always the authenticated caller; no user id is accepted.
 * - Items are processed independently: one bad item never blocks the rest (see SyncBatchResponseSchema).
 */

export const SYNC_BATCH_MAX_ITEMS = 100;

/** Matches local_outbox_queue.payload_type on the device. */
export const SYNC_EVENT_TYPES = [
  "VISIT_SUBMISSION",
  "MR_DIVERTED",
  "LEFT_WITHOUT_SUBMIT",
  "YELLOW_ALERT",
  "EOD_AUTO_DIVERT",
  "JOINT_VISIT_ANSWER",
  "DLP_INCIDENT",
  "CONSENT_RECORD",
  "LOCATION_PING",
  "LOCATION_HEARTBEAT",
  "AD_HOC_STOP_ADDED",
  "ROUTE_START",
  "ROUTE_ENDED",
] as const;
export const SyncEventTypeSchema = z.enum(SYNC_EVENT_TYPES);
export type SyncEventType = z.infer<typeof SyncEventTypeSchema>;

/**
 * local_outbox_queue.priority: 1 = Route start + ad-hoc stops + visit submissions, 2 = Diverts / alerts / End Route,
 * 3 = Joint / DLP / Consent, 4 = Pings. ROUTE_START shares priority 1 and is ordered ahead of every other row for
 * the same route (server batch reorder + the device flusher). An ad-hoc stop still precedes (FIFO) the visit of
 * its own targets; ROUTE_ENDED is created last on the device, so it follows every visit and divert queued before it.
 */
export const SYNC_EVENT_PRIORITY: Record<SyncEventType, 1 | 2 | 3 | 4> = {
  ROUTE_START: 1,
  AD_HOC_STOP_ADDED: 1,
  VISIT_SUBMISSION: 1,
  MR_DIVERTED: 2,
  LEFT_WITHOUT_SUBMIT: 2,
  YELLOW_ALERT: 2,
  EOD_AUTO_DIVERT: 2,
  ROUTE_ENDED: 2,
  JOINT_VISIT_ANSWER: 3,
  DLP_INCIDENT: 3,
  CONSENT_RECORD: 3,
  LOCATION_PING: 4,
  LOCATION_HEARTBEAT: 4,
};

/* -------------------------------------------------------------------------- */
/* Payloads defined here                                                      */
/* -------------------------------------------------------------------------- */

/** JOINT_VISIT_ANSWER: the ASM's YES / NO on a bell card (`occurred_at` = device answer time). */
export const JointVisitAnswerPayloadSchema = z
  .strictObject({
    joint_visit_card_id: z.uuid(),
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
export type JointVisitAnswerPayload = z.output<typeof JointVisitAnswerPayloadSchema>;

/** DLP_INCIDENT: a screenshot / screen-capture attempt on a protected screen. Visible to Senior Manager + CEO only. */
export const DLP_INCIDENT_TYPES = ["SCREENSHOT", "SCREEN_RECORDING", "SCREEN_MIRRORING"] as const;
export const DlpIncidentTypeSchema = z.enum(DLP_INCIDENT_TYPES);
export type DlpIncidentType = z.infer<typeof DlpIncidentTypeSchema>;

export const DlpIncidentPayloadSchema = z.strictObject({
  incident_type: DlpIncidentTypeSchema,
  /** The protected screen the attempt happened on (e.g. "clinical", "directory", "map", "revenue"). */
  screen_name: z.string().trim().min(1).max(64),
  app_version: z.string().trim().min(1).max(32).optional(),
  /** Optional link to the stop the MR was working on. */
  route_stop_target_id: z.uuid().optional(),
});
export type DlpIncidentPayload = z.output<typeof DlpIncidentPayloadSchema>;

const evidenceValueSchema = z.union([z.string().max(256), z.number(), z.boolean()]);

/** CONSENT_RECORD: DPDP consent captured from a doctor / chemist (append-only consent_records). */
export const ConsentRecordPayloadSchema = z
  .strictObject({
    target_type: TargetTypeSchema,
    doctor_id: z.uuid().optional(),
    chemist_id: z.uuid().optional(),
    consent_type: ConsentTypeSchema,
    granted: z.boolean(),
    notice_version: z.string().trim().min(1).max(32),
    /** Small flat evidence map (e.g. capture method); bounded so it cannot become a payload smuggler. */
    evidence: z.record(z.string().min(1).max(64), evidenceValueSchema).default({}),
  })
  .refine(
    (c) =>
      c.target_type === "DOCTOR"
        ? c.doctor_id !== undefined && c.chemist_id === undefined
        : c.chemist_id !== undefined && c.doctor_id === undefined,
    { message: "A DOCTOR consent needs doctor_id only; a CHEMIST consent needs chemist_id only" },
  )
  .refine((c) => Object.keys(c.evidence).length <= 10, {
    path: ["evidence"],
    message: "Evidence can hold at most 10 entries",
  });
export type ConsentRecordPayload = z.output<typeof ConsentRecordPayloadSchema>;

/* -------------------------------------------------------------------------- */
/* Batch item (discriminated union of the sync event types)                    */
/* -------------------------------------------------------------------------- */

const item = <T extends (typeof SYNC_EVENT_TYPES)[number], P extends z.ZodType>(eventType: T, payload: P) =>
  z.strictObject({
    client_uuid: z.uuid(),
    event_type: z.literal(eventType),
    /** Device GNSS / action timestamp. */
    occurred_at: IsoInstantSchema,
    payload,
  });

export const SyncItemSchema = z.discriminatedUnion("event_type", [
  item("VISIT_SUBMISSION", VisitSubmissionPayloadSchema),
  item("MR_DIVERTED", MrDivertedPayloadSchema),
  item("LEFT_WITHOUT_SUBMIT", LeftWithoutSubmitPayloadSchema),
  item("YELLOW_ALERT", YellowAlertPayloadSchema),
  item("EOD_AUTO_DIVERT", EodAutoDivertPayloadSchema),
  item("JOINT_VISIT_ANSWER", JointVisitAnswerPayloadSchema),
  item("DLP_INCIDENT", DlpIncidentPayloadSchema),
  item("CONSENT_RECORD", ConsentRecordPayloadSchema),
  item("LOCATION_PING", LocationPingPayloadSchema),
  item("LOCATION_HEARTBEAT", LocationPingPayloadSchema),
  item("AD_HOC_STOP_ADDED", AdHocStopAddedPayloadSchema),
  item("ROUTE_START", RouteStartPayloadSchema),
  item("ROUTE_ENDED", RouteEndedPayloadSchema),
]);
export type SyncItem = z.output<typeof SyncItemSchema>;
export type SyncItemOf<T extends SyncEventType> = Extract<SyncItem, { event_type: T }>;

/** POST /api/sync/batch body. */
export const SyncBatchRequestSchema = z
  .strictObject({
    items: z.array(SyncItemSchema).min(1).max(SYNC_BATCH_MAX_ITEMS),
  })
  .refine((b) => new Set(b.items.map((i) => i.client_uuid)).size === b.items.length, {
    path: ["items"],
    message: "client_uuid must be unique within a batch",
  });
export type SyncBatchRequest = z.output<typeof SyncBatchRequestSchema>;

/**
 * What the server validates up front on POST /api/sync/batch: only the batch shape (1..100 items, each with a
 * UUID `client_uuid`, all distinct). Each item is then validated on its own against SyncItemSchema, so one
 * malformed payload is a REJECTED result for that `client_uuid` and never a 400 for the whole batch.
 */
export const SyncBatchEnvelopeSchema = z
  .strictObject({
    items: z.array(z.looseObject({ client_uuid: z.uuid() })).min(1).max(SYNC_BATCH_MAX_ITEMS),
  })
  .refine((b) => new Set(b.items.map((i) => i.client_uuid)).size === b.items.length, {
    path: ["items"],
    message: "client_uuid must be unique within a batch",
  });
export type SyncBatchEnvelope = z.output<typeof SyncBatchEnvelopeSchema>;

/* -------------------------------------------------------------------------- */
/* Per-item response                                                          */
/* -------------------------------------------------------------------------- */

/** Machine-readable per-item rejection codes (database guard messages + generic API codes). */
export const SYNC_ERROR_CODES = [
  "VALIDATION_FAILED",
  "FORBIDDEN",
  "NOT_FOUND",
  "ROUTE_NOT_STARTED",
  "ROUTE_NOT_TODAY",
  "ROUTE_ALREADY_ENDED",
  "OCCURRED_AT_IN_FUTURE",
  "TARGET_ALREADY_CLOSED",
  "TARGET_NOT_ACTIVE",
  "TARGET_NOT_IN_MR_AREA",
  "TARGET_ALREADY_ON_ROUTE",
  "QUESTION_BANK_INCOMPLETE",
  "ALL_QUESTIONS_UNANSWERED",
  "SNIPER_TOO_FAR",
  "STOCK_CHECK_NOT_ALLOWED",
  "QUESTIONNAIRE_MISMATCH",
  "JOINT_ALREADY_DECIDED",
  "JOINT_WINDOW_EXPIRED",
  "JOINT_NOTE_REQUIRED",
  "JOINT_STAMP_INCOMPLETE",
  "JOINT_CAPTURE_OUT_OF_WINDOW",
  "JOINT_ACCURACY_TOO_LOW",
  "JOINT_OUT_OF_RANGE",
  "INTERNAL_ERROR",
] as const;
export const SyncErrorCodeSchema = z.enum(SYNC_ERROR_CODES);
export type SyncErrorCode = z.infer<typeof SyncErrorCodeSchema>;

/**
 * A replayed duplicate is ACCEPTED (idempotent). REJECTED items are not retried by the device unless
 * `retryable` is true (e.g. a failed joint-visit GPS check leaves the card open until the window expires).
 */
export const SyncItemResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    client_uuid: z.uuid(),
    status: z.literal("ACCEPTED"),
  }),
  z.strictObject({
    client_uuid: z.uuid(),
    status: z.literal("REJECTED"),
    error_code: SyncErrorCodeSchema,
    retryable: z.boolean(),
  }),
]);
export type SyncItemResult = z.output<typeof SyncItemResultSchema>;

/** One result per request item, in request order. */
export const SyncBatchResponseSchema = z.strictObject({
  results: z.array(SyncItemResultSchema).min(1).max(SYNC_BATCH_MAX_ITEMS),
});
export type SyncBatchResponse = z.output<typeof SyncBatchResponseSchema>;
