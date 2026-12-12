import { z } from "zod";

export const ROLES = ["MR", "ASM", "RBM", "SENIOR_MANAGER", "CEO"] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const VISIT_STATUSES = [
  "PLANNED",
  "ARRIVED",
  "COMPLETED",
  "ON_SITE",
  "SUBMITTED_VIA_WATERMARK",
  "DID_NOT_MEET",
  "MR_DIVERTED",
  "LEFT_WITHOUT_SUBMIT",
  "EOD_AUTO_DIVERT",
  "UNAPPROVED_DEVIATION",
  "INVALIDATED",
] as const;
export const VisitStatusSchema = z.enum(VISIT_STATUSES);
export type VisitStatus = z.infer<typeof VisitStatusSchema>;

/**
 * Order matches the Postgres enum (drizzle/0009 appends the last two). Permanent codes exist only
 * for ACTIVE / INACTIVE rows; PENDING_APPROVAL, PIN_REDROP_REQUIRED and REJECTED rows have code NULL.
 */
export const ENTITY_STATUSES = [
  "PENDING_APPROVAL",
  "ACTIVE",
  "REJECTED",
  "PIN_REDROP_REQUIRED",
  "INACTIVE",
] as const;
export const EntityStatusSchema = z.enum(ENTITY_STATUSES);
export type EntityStatus = z.infer<typeof EntityStatusSchema>;

/** chemists.customer_status: NEW until the ASM marks the chemist EXISTING (one-way; the date is server-stamped). */
export const CUSTOMER_STATUSES = ["NEW", "EXISTING"] as const;
/** Add Chemist Section 1 "Chemist Status": NEW (prospect) or EXISTING (already buying). */
export const CHEMIST_CUSTOMER_STATUSES = CUSTOMER_STATUSES;
export const CustomerStatusSchema = z.enum(CUSTOMER_STATUSES);
export type CustomerStatus = z.infer<typeof CustomerStatusSchema>;

export const FACILITY_TYPES = ["FRONT_DOOR", "MAIN_GATE"] as const;
export const FacilityTypeSchema = z.enum(FACILITY_TYPES);
export type FacilityType = z.infer<typeof FacilityTypeSchema>;

export const USER_STATUSES = ["ACTIVE", "SUSPENDED", "EXITED"] as const;
export const UserStatusSchema = z.enum(USER_STATUSES);
export type UserStatus = z.infer<typeof UserStatusSchema>;

/** Machine-readable 401 codes raised by `app.begin_session` and the JWT layer. */
export const SESSION_ERROR_CODES = [
  "USER_SUSPENDED",
  "USER_EXITED",
  "TOKEN_EXPIRED",
  "ROLE_MISMATCH",
] as const;
export const SessionErrorCodeSchema = z.enum(SESSION_ERROR_CODES);
export type SessionErrorCode = z.infer<typeof SessionErrorCodeSchema>;

export const DEVICE_PLATFORMS = ["ANDROID", "IOS"] as const;
export const DevicePlatformSchema = z.enum(DEVICE_PLATFORMS);
export type DevicePlatform = z.infer<typeof DevicePlatformSchema>;

export const TARGET_TYPES = ["DOCTOR", "CHEMIST"] as const;
export const TargetTypeSchema = z.enum(TARGET_TYPES);
export type TargetType = z.infer<typeof TargetTypeSchema>;

export const DOCTOR_CATEGORIES = ["A", "B", "C"] as const;
export const DoctorCategorySchema = z.enum(DOCTOR_CATEGORIES);
export type DoctorCategory = z.infer<typeof DoctorCategorySchema>;

export const APPROVAL_DECISIONS = ["PENDING", "APPROVED", "REJECTED"] as const;
export const ApprovalDecisionSchema = z.enum(APPROVAL_DECISIONS);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ENTITY_APPROVAL_ACTIONS = [
  "CREATED",
  "EDITED",
  "PIN_REDROPPED",
  "FACILITY_CONVERTED",
  "CHEMIST_RELINKED",
  "APPROVED",
  "REJECTED",
  "PIN_REDROP_REQUESTED",
  "STATUS_CHANGED",
  "RELOCATED",
] as const;
export const EntityApprovalActionSchema = z.enum(ENTITY_APPROVAL_ACTIONS);
export type EntityApprovalAction = z.infer<typeof EntityApprovalActionSchema>;

export const ROUTE_PLAN_STATUSES = ["DRAFT", "PUBLISHED"] as const;
export const RoutePlanStatusSchema = z.enum(ROUTE_PLAN_STATUSES);
export type RoutePlanStatus = z.infer<typeof RoutePlanStatusSchema>;

/** Only `WORKDAY` carries stops and can be started. Sunday is off by default (no plan) but may be planned as a `WORKDAY`. */
export const ROUTE_DAY_TYPES = ["WORKDAY", "LEAVE", "HOLIDAY", "TRAINING"] as const;
export const RouteDayTypeSchema = z.enum(ROUTE_DAY_TYPES);
export type RouteDayType = z.infer<typeof RouteDayTypeSchema>;

/** Who put a stop on the route. Only `MR_AD_HOC` stops are unapproved deviations. */
export const STOP_ORIGINS = ["ASM_PLANNED", "ASM_MID_DAY", "MR_AD_HOC"] as const;
export const StopOriginSchema = z.enum(STOP_ORIGINS);
export type StopOrigin = z.infer<typeof StopOriginSchema>;

export const DEVIATION_STATUSES = [
  "UNAPPROVED_DEVIATION",
  "APPROVED",
  "REJECTED",
  "INVALIDATED",
] as const;
export const DeviationStatusSchema = z.enum(DEVIATION_STATUSES);
export type DeviationStatus = z.infer<typeof DeviationStatusSchema>;

export const QUESTION_TYPES = ["DROPDOWN", "RADIO", "MULTI_SELECT", "TEXT"] as const;
export const QuestionTypeSchema = z.enum(QUESTION_TYPES);
export type QuestionType = z.infer<typeof QuestionTypeSchema>;

export const QUESTIONNAIRE_SOURCE_TYPES = ["STATIC_BANK", "AI_GENERATED", "OFFLINE_FALLBACK"] as const;
export const QuestionnaireSourceTypeSchema = z.enum(QUESTIONNAIRE_SOURCE_TYPES);
export type QuestionnaireSourceType = z.infer<typeof QuestionnaireSourceTypeSchema>;

export const QUESTIONNAIRE_STATUSES = ["PENDING", "SUBMITTED", "INVALIDATED"] as const;
export const QuestionnaireStatusSchema = z.enum(QUESTIONNAIRE_STATUSES);
export type QuestionnaireStatus = z.infer<typeof QuestionnaireStatusSchema>;

export const PING_KINDS = ["LOCATION_PING", "LOCATION_HEARTBEAT"] as const;
export const PingKindSchema = z.enum(PING_KINDS);
export type PingKind = z.infer<typeof PingKindSchema>;

export const FIELD_ALERT_TYPES = ["RED_ALERT", "YELLOW_ALERT", "DLP_INCIDENT"] as const;
export const FieldAlertTypeSchema = z.enum(FIELD_ALERT_TYPES);
export type FieldAlertType = z.infer<typeof FieldAlertTypeSchema>;

export const JOINT_VISIT_STATUSES = ["PENDING", "NO", "EXPIRED", "JOINT_VISIT"] as const;
export const JointVisitStatusSchema = z.enum(JOINT_VISIT_STATUSES);
export type JointVisitStatus = z.infer<typeof JointVisitStatusSchema>;

export const NOTIFICATION_CHANNELS = ["EXPO_PUSH", "WEBSOCKET"] as const;
export const NotificationChannelSchema = z.enum(NOTIFICATION_CHANNELS);
export type NotificationChannel = z.infer<typeof NotificationChannelSchema>;

export const NOTIFICATION_STATUSES = ["QUEUED", "SENT", "DELIVERED", "FAILED"] as const;
export const NotificationStatusSchema = z.enum(NOTIFICATION_STATUSES);
export type NotificationStatus = z.infer<typeof NotificationStatusSchema>;

export const CONSENT_TYPES = ["DATA_PROCESSING", "WHATSAPP_MEDICAL_UPDATES"] as const;
export const ConsentTypeSchema = z.enum(CONSENT_TYPES);
export type ConsentType = z.infer<typeof ConsentTypeSchema>;

export const PII_ACCESS_ACTIONS = [
  "BULK_EXPORT",
  "PII_DOWNLOAD",
  "SIGNED_URL_ISSUED",
  "ERASURE_EXECUTED",
] as const;
export const PiiAccessActionSchema = z.enum(PII_ACCESS_ACTIONS);
export type PiiAccessAction = z.infer<typeof PiiAccessActionSchema>;

export const EXEC_QUERY_STATUSES = ["EXECUTED", "REJECTED", "FAILED", "TIMED_OUT"] as const;
export const ExecQueryStatusSchema = z.enum(EXEC_QUERY_STATUSES);
export type ExecQueryStatus = z.infer<typeof ExecQueryStatusSchema>;

export const STOCKIST_UPLOAD_STATUSES = [
  "UPLOADED",
  "EXTRACTING",
  "EXTRACTED",
  "MATCHED",
  "FAILED",
  "PURGED",
] as const;
export const StockistUploadStatusSchema = z.enum(STOCKIST_UPLOAD_STATUSES);
export type StockistUploadStatus = z.infer<typeof StockistUploadStatusSchema>;

export const SALES_MATCH_STATUSES = [
  "UNMATCHED",
  "AUTO_MATCHED",
  "MANUALLY_MATCHED",
  "NO_MATCH",
] as const;
export const SalesMatchStatusSchema = z.enum(SALES_MATCH_STATUSES);
export type SalesMatchStatus = z.infer<typeof SalesMatchStatusSchema>;
