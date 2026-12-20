import {
  APPROVAL_DECISIONS,
  AREA_CODE_PATTERN,
  CHEMIST_CODE_PATTERN,
  CONSENT_TYPES,
  DOCTOR_CODE_PATTERN,
  DOCTOR_MATCH_CRITERIA,
  DOCTOR_MATCH_STATUSES,
  EMPLOYEE_CODE_PATTERN,
  INDIAN_MOBILE_PATTERN,
  DEVIATION_STATUSES,
  DEVICE_PLATFORMS,
  DOCTOR_CATEGORIES,
  ENTITY_APPROVAL_ACTIONS,
  ENTITY_STATUSES,
  EXEC_QUERY_STATUSES,
  FACILITY_TYPES,
  FIELD_ALERT_TYPES,
  JOINT_VISIT_STATUSES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_STATUSES,
  PII_ACCESS_ACTIONS,
  PING_KINDS,
  QUESTION_TYPES,
  REGION_CODE_PATTERN,
  QUESTIONNAIRE_SOURCE_TYPES,
  QUESTIONNAIRE_STATUSES,
  ROLES,
  ROUTE_DAY_TYPES,
  ROUTE_PLAN_STATUSES,
  SALES_MATCH_STATUSES,
  STOCKIST_UPLOAD_STATUSES,
  STOP_ORIGINS,
  TARGET_TYPES,
  USER_STATUSES,
  VISIT_STATUSES,
  DOCTOR_PROFILES,
  DRAVYA_RELATIONSHIP_STAGES,
} from "@dravya/shared";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgRole,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { geographyPoint } from "./custom-types.ts";

/* -------------------------------------------------------------------------- */
/* Database roles (created and granted in drizzle/0001_security_roles_rls_and_cron.sql) */
/* -------------------------------------------------------------------------- */

export const appRequestRole = pgRole("app_request").existing();
export const appImportMatcherRole = pgRole("app_import_matcher").existing();
export const appReportingRole = pgRole("app_reporting").existing();
export const appAdminRole = pgRole("app_admin").existing();

/* -------------------------------------------------------------------------- */
/* Enums (values are the canonical arrays from @dravya/shared)                */
/* -------------------------------------------------------------------------- */

export const userRoleEnum = pgEnum("user_role", ROLES);
export const userStatusEnum = pgEnum("user_status", USER_STATUSES);
export const devicePlatformEnum = pgEnum("device_platform", DEVICE_PLATFORMS);
export const targetTypeEnum = pgEnum("target_type", TARGET_TYPES);
export const entityStatusEnum = pgEnum("entity_status", ENTITY_STATUSES);
export const facilityTypeEnum = pgEnum("facility_type", FACILITY_TYPES);
export const doctorCategoryEnum = pgEnum("doctor_category", DOCTOR_CATEGORIES);
export const approvalDecisionEnum = pgEnum("approval_decision", APPROVAL_DECISIONS);
export const entityApprovalActionEnum = pgEnum("entity_approval_action", ENTITY_APPROVAL_ACTIONS);
export const routePlanStatusEnum = pgEnum("route_plan_status", ROUTE_PLAN_STATUSES);
export const routeDayTypeEnum = pgEnum("route_day_type", ROUTE_DAY_TYPES);
export const stopOriginEnum = pgEnum("stop_origin", STOP_ORIGINS);
export const visitStatusEnum = pgEnum("visit_status", VISIT_STATUSES);
export const deviationStatusEnum = pgEnum("deviation_status", DEVIATION_STATUSES);
export const questionTypeEnum = pgEnum("question_type", QUESTION_TYPES);
export const questionnaireSourceTypeEnum = pgEnum(
  "questionnaire_source_type",
  QUESTIONNAIRE_SOURCE_TYPES,
);
export const questionnaireStatusEnum = pgEnum("questionnaire_status", QUESTIONNAIRE_STATUSES);
export const pingKindEnum = pgEnum("ping_kind", PING_KINDS);
export const fieldAlertTypeEnum = pgEnum("field_alert_type", FIELD_ALERT_TYPES);
export const jointVisitStatusEnum = pgEnum("joint_visit_status", JOINT_VISIT_STATUSES);
export const notificationChannelEnum = pgEnum("notification_channel", NOTIFICATION_CHANNELS);
export const notificationStatusEnum = pgEnum("notification_status", NOTIFICATION_STATUSES);
export const consentTypeEnum = pgEnum("consent_type", CONSENT_TYPES);
export const piiAccessActionEnum = pgEnum("pii_access_action", PII_ACCESS_ACTIONS);
export const execQueryStatusEnum = pgEnum("exec_query_status", EXEC_QUERY_STATUSES);
export const stockistUploadStatusEnum = pgEnum("stockist_upload_status", STOCKIST_UPLOAD_STATUSES);
export const salesMatchStatusEnum = pgEnum("sales_match_status", SALES_MATCH_STATUSES);
export const doctorMatchCriteriaEnum = pgEnum("doctor_match_criteria", DOCTOR_MATCH_CRITERIA);
export const doctorMatchStatusEnum = pgEnum("doctor_match_status", DOCTOR_MATCH_STATUSES);

/* -------------------------------------------------------------------------- */
/* Column helpers                                                             */
/* -------------------------------------------------------------------------- */

const sqlList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ");
const DOCTOR_PROFILE_SQL_LIST = sqlList(DOCTOR_PROFILES);
const DRAVYA_STAGE_SQL_LIST = sqlList(DRAVYA_RELATIONSHIP_STAGES);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz("created_at").notNull().defaultNow();
const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Device-captured pin. `location` is derived so PostGIS and the Haversine inputs never diverge. */
const pinColumns = () => ({
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  pinAccuracyMeters: real("pin_accuracy_meters").notNull(),
  pinCapturedAt: timestamptz("pin_captured_at").notNull(),
  location: geographyPoint("location")
    .notNull()
    .generatedAlwaysAs(
      sql`extensions.st_setsrid(extensions.st_makepoint(longitude, latitude), 4326)::extensions.geography`,
    ),
});

const pinChecks = (table: string) => [
  check(`${table}_latitude_range`, sql`latitude BETWEEN -90 AND 90`),
  check(`${table}_longitude_range`, sql`longitude BETWEEN -180 AND 180`),
  check(`${table}_pin_accuracy_non_negative`, sql`pin_accuracy_meters >= 0`),
];

/**
 * Migration 0014: the live GPS fix (<= 20 m) the pin was dropped at. Express requires the pin to sit on it
 * (<= 0.5 m, MAX_PIN_ANCHOR_OFFSET_METERS); app_private.stamp_entity_geo keeps its looser <= 100 m backstop.
 * Also the server-measured nearest same-Micro-Area duplicate (<= 100 m) and the offline client_uuid. NULL anchors = legacy rows and MAIN_GATE joiners (they reuse the gate's pin).
 */
const anchorColumns = () => ({
  whatsappNumber: text("whatsapp_number"),
  gpsAnchorLat: doublePrecision("gps_anchor_lat"),
  gpsAnchorLng: doublePrecision("gps_anchor_lng"),
  gpsAccuracyMeters: doublePrecision("gps_accuracy_meters"),
  nearestDuplicateDistanceM: doublePrecision("nearest_duplicate_distance_m"),
  clientUuid: uuid("client_uuid"),
});

const anchorChecks = (table: string) => [
  check(
    `${table}_gps_anchor_complete`,
    sql`(gps_anchor_lat IS NULL) = (gps_anchor_lng IS NULL) AND (gps_anchor_lat IS NULL) = (gps_accuracy_meters IS NULL)`,
  ),
  check(
    `${table}_gps_anchor_range`,
    sql`gps_anchor_lat IS NULL OR (gps_anchor_lat BETWEEN -90 AND 90 AND gps_anchor_lng BETWEEN -180 AND 180)`,
  ),
  check(`${table}_gps_accuracy_gate`, sql`gps_accuracy_meters IS NULL OR gps_accuracy_meters BETWEEN 0 AND 20`),
  check(`${table}_nearest_duplicate_non_negative`, sql`nearest_duplicate_distance_m IS NULL OR nearest_duplicate_distance_m >= 0`),
  check(`${table}_whatsapp_format`, sql`whatsapp_number IS NULL OR whatsapp_number ~ '^\\+?[0-9][0-9 -]{5,17}[0-9]$'`),
  uniqueIndex(`${table}_client_uuid_key`).on(sql`client_uuid`).where(sql`client_uuid IS NOT NULL`),
];

/** Exactly one of doctor_id / chemist_id is set, matching target_type. */
const exactlyOneTarget = (table: string) =>
  check(
    `${table}_exactly_one_target`,
    sql`(target_type = 'DOCTOR' AND doctor_id IS NOT NULL AND chemist_id IS NULL)
      OR (target_type = 'CHEMIST' AND chemist_id IS NOT NULL AND doctor_id IS NULL)`,
  );

/* ========================================================================== */
/* 1. Users & Hierarchy                                                       */
/* ========================================================================== */

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Trigger-assigned from a per-role sequence and immutable (migration 0002); NULL only for the CEO.
    employeeCode: text("employee_code").unique(),
    fullName: text("full_name").notNull(),
    email: text("email").notNull(),
    phone: text("phone").notNull(),
    // scrypt$N$r$p$salt$hash (src/auth/password.ts). Readable only by app_admin (migration 0005).
    passwordHash: text("password_hash").notNull(),
    mustChangePassword: boolean("must_change_password").notNull().default(true),
    role: userRoleEnum("role").notNull(),
    status: userStatusEnum("status").notNull().default("ACTIVE"),
    managerId: uuid("manager_id").references((): AnyPgColumn => users.id, {
      onDelete: "restrict",
    }),
    devicePlatform: devicePlatformEnum("device_platform"),
    pushToken: text("push_token"),
    statusChangedAt: timestamptz("status_changed_at"),
    // Who last changed `status` and at which tier (migration 0012): a lower tier cannot undo a higher tier's suspension.
    statusChangedBy: uuid("status_changed_by").references((): AnyPgColumn => users.id, { onDelete: "restrict" }),
    statusChangedByRole: userRoleEnum("status_changed_by_role"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("users_email_lower_key").on(sql`lower(email)`),
    uniqueIndex("users_single_ceo_key").on(t.role).where(sql`role = 'CEO'`),
    index("users_manager_id_idx").on(t.managerId),
    check("users_manager_not_self", sql`manager_id IS DISTINCT FROM id`),
    check("users_only_ceo_has_no_manager", sql`(role = 'CEO') = (manager_id IS NULL)`),
    check("users_only_ceo_has_no_employee_code", sql`(role = 'CEO') = (employee_code IS NULL)`),
    check(
      "users_employee_code_format",
      sql`employee_code IS NULL OR employee_code ~ '${sql.raw(EMPLOYEE_CODE_PATTERN)}'`,
    ),
    check("users_phone_format", sql`phone ~ '${sql.raw(INDIAN_MOBILE_PATTERN)}'`),
    check(
      "users_password_hash_format",
      sql`password_hash ~ '^scrypt\\$[0-9]+\\$[0-9]+\\$[0-9]+\\$[A-Za-z0-9+/=]+\\$[A-Za-z0-9+/=]+$'`,
    ),
  ],
).enableRLS();

/**
 * Rotating refresh tokens (migration 0012). Only the SHA-256 of the opaque token is stored. Every token descends from
 * one login `family_id`; presenting an already-rotated token revokes the whole family. Reachable by app_admin only.
 */
export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    familyId: uuid("family_id").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamptz("expires_at").notNull(),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("refresh_tokens_family_idx").on(t.familyId),
    index("refresh_tokens_user_idx").on(t.userId),
  ],
).enableRLS();

/** Maintained exclusively by the `users` trigger in migration 0001. Includes depth-0 self rows. */
export const userHierarchyClosure = pgTable(
  "user_hierarchy_closure",
  {
    ancestorId: uuid("ancestor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    descendantId: uuid("descendant_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    depth: smallint("depth").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ancestorId, t.descendantId] }),
    index("user_hierarchy_closure_descendant_idx").on(t.descendantId, t.ancestorId),
    check("user_hierarchy_closure_depth_non_negative", sql`depth >= 0`),
  ],
).enableRLS();

/** Personal diary. Strictly self-scoped: no hierarchy, CEO, export, or AI access. */
export const userCalendarEvents = pgTable(
  "user_calendar_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    notes: text("notes"),
    startsAt: timestamptz("starts_at").notNull(),
    endsAt: timestamptz("ends_at").notNull(),
    isAllDay: boolean("is_all_day").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("user_calendar_events_user_starts_idx").on(t.userId, t.startsAt),
    check("user_calendar_events_range", sql`ends_at >= starts_at`),
  ],
).enableRLS();

/* ========================================================================== */
/* 2. Territory & Geography                                                   */
/* ========================================================================== */

export const states = pgTable(
  "states",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull().unique(),
    name: text("name").notNull().unique(),
    seniorManagerUserId: uuid("senior_manager_user_id").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("states_senior_manager_idx").on(t.seniorManagerUserId),
    check("states_code_format", sql`code ~ '^[A-Z]{2,3}$'`),
  ],
).enableRLS();

/** A city is a Region: the RBM unit. Its owner lives in region_rbm_assignments, never on this row. */
export const cities = pgTable(
  "cities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stateId: uuid("state_id")
      .notNull()
      .references(() => states.id),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("cities_state_name_key").on(t.stateId, t.name),
    check("cities_code_format", sql`code ~ '${sql.raw(REGION_CODE_PATTERN)}'`),
  ],
).enableRLS();

/** One Region has at most one RBM (UNIQUE city_id); one RBM may hold many Regions. rbm_id must be an RBM (trigger). */
export const regionRbmAssignments = pgTable(
  "region_rbm_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cityId: uuid("city_id")
      .notNull()
      .unique()
      .references(() => cities.id, { onDelete: "restrict" }),
    rbmId: uuid("rbm_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    assignedBy: uuid("assigned_by")
      .notNull()
      .references(() => users.id),
    assignedAt: timestamptz("assigned_at").notNull().defaultNow(),
  },
  (t) => [index("region_rbm_assignments_rbm_idx").on(t.rbmId)],
).enableRLS();

/** A Zone's RBM is its Region's RBM. asm_id starts NULL; one ASM may hold Zones across that RBM's Regions. */
export const zones = pgTable(
  "zones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cityId: uuid("city_id")
      .notNull()
      .references(() => cities.id),
    name: text("name").notNull(),
    asmId: uuid("asm_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("zones_city_name_key").on(t.cityId, t.name),
    // Target of areas_zone_city_fk, which pins an Area's Zone to the Area's own Region.
    unique("zones_id_city_id_key").on(t.id, t.cityId),
    index("zones_asm_idx").on(t.asmId),
  ],
).enableRLS();

/**
 * Codes like BLR-JAY-01; a split keeps 01A and creates 01B (no parent id by design).
 * zone_id NULL = ungrouped in the Region tray. Deleting a Zone returns its Areas to the tray
 * (the migration declares ON DELETE SET NULL (zone_id) so city_id survives).
 */
export const areas = pgTable(
  "areas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cityId: uuid("city_id")
      .notNull()
      .references(() => cities.id, { onDelete: "restrict" }),
    zoneId: uuid("zone_id"),
    name: text("name").notNull(),
    code: text("code").notNull().unique(),
    areaCode: text("area_code").notNull(),
    sequenceNumber: smallint("sequence_number").notNull(),
    splitSuffix: text("split_suffix"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: "areas_zone_city_fk",
      columns: [t.zoneId, t.cityId],
      foreignColumns: [zones.id, zones.cityId],
    }).onDelete("set null"),
    index("areas_zone_idx").on(t.zoneId),
    index("areas_city_idx").on(t.cityId),
    check("areas_code_format", sql`code ~ '${sql.raw(AREA_CODE_PATTERN)}'`),
    check("areas_area_code_format", sql`area_code ~ '^[A-Z]{2,4}$'`),
    check("areas_sequence_range", sql`sequence_number BETWEEN 1 AND 99`),
    check("areas_split_suffix_format", sql`split_suffix IS NULL OR split_suffix ~ '^[A-Z]$'`),
  ],
).enableRLS();

/** Blocks / layouts inside an Area (e.g. 8th Block). A split re-points area_id; doctors and chemists follow. */
export const microAreas = pgTable(
  "micro_areas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    areaId: uuid("area_id")
      .notNull()
      .references(() => areas.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("micro_areas_area_name_key").on(t.areaId, t.name)],
).enableRLS();

/** MR ↔ Area allocation history. One active MR per Area. */
export const areaAssignments = pgTable(
  "area_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    areaId: uuid("area_id")
      .notNull()
      .references(() => areas.id, { onDelete: "cascade" }),
    mrUserId: uuid("mr_user_id")
      .notNull()
      .references(() => users.id),
    assignedBy: uuid("assigned_by")
      .notNull()
      .references(() => users.id),
    assignedAt: timestamptz("assigned_at").notNull().defaultNow(),
    unassignedAt: timestamptz("unassigned_at"),
    unassignedBy: uuid("unassigned_by").references(() => users.id),
  },
  (t) => [
    uniqueIndex("area_assignments_one_active_mr")
      .on(t.areaId)
      .where(sql`unassigned_at IS NULL`),
    index("area_assignments_active_mr_idx")
      .on(t.mrUserId)
      .where(sql`unassigned_at IS NULL`),
    check(
      "area_assignments_unassign_consistency",
      sql`(unassigned_at IS NULL) = (unassigned_by IS NULL) AND (unassigned_at IS NULL OR unassigned_at >= assigned_at)`,
    ),
  ],
).enableRLS();

/** Splitting Area 01 into 01A / 01B moves the selected micro_area_ids to the new Area on approval. */
export const territorySplitRequests = pgTable(
  "territory_split_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceAreaId: uuid("source_area_id")
      .notNull()
      .references(() => areas.id),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    microAreaIds: uuid("micro_area_ids").array().notNull(),
    proposedSourceCode: text("proposed_source_code").notNull(),
    proposedNewCode: text("proposed_new_code").notNull(),
    newAreaName: text("new_area_name").notNull(),
    status: approvalDecisionEnum("status").notNull().default("PENDING"),
    reviewedBy: uuid("reviewed_by").references(() => users.id),
    reviewedAt: timestamptz("reviewed_at"),
    rejectionReason: text("rejection_reason"),
    newAreaId: uuid("new_area_id").references(() => areas.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("territory_split_requests_one_pending")
      .on(t.sourceAreaId)
      .where(sql`status = 'PENDING'`),
    check("territory_split_requests_has_micro_areas", sql`cardinality(micro_area_ids) >= 1`),
    check(
      "territory_split_requests_review_consistency",
      sql`(status = 'PENDING') = (reviewed_at IS NULL) AND (reviewed_at IS NULL) = (reviewed_by IS NULL)`,
    ),
    check(
      "territory_split_requests_approved_has_target",
      sql`status <> 'APPROVED' OR new_area_id IS NOT NULL`,
    ),
  ],
).enableRLS();

/* ========================================================================== */
/* 3. Entities & Approvals                                                    */
/* ========================================================================== */

export const doctors = pgTable(
  "doctors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // NULL until approval: a trigger stamps DHC26HCPA… on the first transition to ACTIVE (never on INSERT
    // as pending, never on REJECTED, so no sequence number is burned) and it is immutable afterwards.
    code: text("code").unique(),
    fullName: text("full_name").notNull(),
    phone: text("phone"),
    email: text("email"),
    specialty: text("specialty"),
    qualification: text("qualification"),
    category: doctorCategoryEnum("category"),
    facilityType: facilityTypeEnum("facility_type").notNull(),
    // Doctors joining a Main Gate share that gate's pin, dwell timer, and watermark.
    sharedPinDoctorId: uuid("shared_pin_doctor_id").references((): AnyPgColumn => doctors.id, {
      onDelete: "set null",
    }),
    // Territory is derived via micro_areas.area_id, so a split moves doctors with their block.
    microAreaId: uuid("micro_area_id")
      .notNull()
      .references(() => microAreas.id, { onDelete: "restrict" }),
    address: text("address"),
    clinicName: text("clinic_name"),
    timings: text("timings"),
    dateOfBirth: date("date_of_birth"),
    medicalRegNumber: text("medical_reg_number"),
    // Hidden background link between confirmed multi-clinic rows of one person (RBM decision). No
    // request-path role holds any privilege on this column, so MR / ASM never see it.
    identityGroupId: uuid("identity_group_id"),
    gender: text("gender"),
    // Dispenses from the clinic itself: zero linked chemists (Shelf Stock Check applies to the doctor).
    isDispensing: boolean("is_dispensing").notNull().default(false),
    opdWindow: text("opd_window"),
    ...anchorColumns(),
    ...pinColumns(),
    status: entityStatusEnum("status").notNull().default("PENDING_APPROVAL"),
    // Stamped by trigger from users.role at INSERT; decides who approves (MR -> ASM, ASM -> RBM).
    submittedByRole: userRoleEnum("submitted_by_role").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamptz("approved_at"),
    rejectionReason: text("rejection_reason"),
    totalVisitCount: integer("total_visit_count").notNull().default(0),
    // Highest profiling stage completed (migration 0018); raised only by the doctor_visit_logs_advance_stage trigger.
    completedVisitStage: integer("completed_visit_stage").notNull().default(0),
    // Profile summary (migration 0019), mirrored from doctor_profile_snapshots by its SECURITY DEFINER trigger only.
    primaryProfile: text("primary_profile"),
    doctorTier: text("doctor_tier"),
    dravyaStage: text("dravya_stage"),
    // Generated: the canonical forms every duplicate guard and the same-RBM matcher compare.
    normalizedName: text("normalized_name").generatedAlwaysAs(
      sql`btrim(regexp_replace(regexp_replace(lower(btrim(full_name)), '^(dr|doctor)[. ]+', ''), '[^[:alnum:]]+', ' ', 'g'))`,
    ),
    normalizedClinicName: text("normalized_clinic_name").generatedAlwaysAs(
      sql`btrim(regexp_replace(lower(clinic_name), '[^[:alnum:]]+', ' ', 'g'))`,
    ),
    normalizedRegNumber: text("normalized_reg_number").generatedAlwaysAs(
      sql`upper(regexp_replace(medical_reg_number, '[^[:alnum:]]', '', 'g'))`,
    ),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("doctors_location_gist").using("gist", t.location),
    index("doctors_micro_area_status_idx").on(t.microAreaId, t.status),
    index("doctors_created_by_idx").on(t.createdBy),
    index("doctors_shared_pin_idx").on(t.sharedPinDoctorId),
    // Same-clinic duplicate guards (REJECTED rows free the slot).
    uniqueIndex("doctors_micro_area_name_clinic_key")
      .on(t.microAreaId, t.normalizedName, t.normalizedClinicName)
      .where(sql`status <> 'REJECTED' AND normalized_clinic_name IS NOT NULL`),
    uniqueIndex("doctors_micro_area_name_reg_key")
      .on(t.microAreaId, t.normalizedName, t.normalizedRegNumber)
      .where(sql`status <> 'REJECTED' AND normalized_reg_number IS NOT NULL`),
    uniqueIndex("doctors_micro_area_name_dob_key")
      .on(t.microAreaId, t.normalizedName, t.dateOfBirth)
      .where(sql`status <> 'REJECTED' AND date_of_birth IS NOT NULL`),
    index("doctors_normalized_name_idx").on(t.normalizedName).where(sql`status <> 'REJECTED'`),
    index("doctors_identity_group_idx").on(t.identityGroupId).where(sql`identity_group_id IS NOT NULL`),
    index("doctors_status_created_by_idx").on(t.status, t.createdBy),
    // Keyset listings: ORDER BY created_at DESC, id DESC, optionally within one micro area (migration 0026).
    index("doctors_micro_area_created_idx").on(t.microAreaId, t.createdAt.desc(), t.id.desc()),
    index("doctors_created_id_idx").on(t.createdAt.desc(), t.id.desc()),
    index("doctors_main_gate_idx")
      .on(t.microAreaId)
      .where(sql`facility_type = 'MAIN_GATE' AND shared_pin_doctor_id IS NULL AND status = 'ACTIVE'`),
    ...pinChecks("doctors"),
    ...anchorChecks("doctors"),
    check("doctors_gender_domain", sql`gender IS NULL OR gender IN ('MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY')`),
    check("doctors_opd_window_domain", sql`opd_window IS NULL OR opd_window IN ('MORNING', 'EVENING', 'BOTH')`),
    check("doctors_total_visit_count_non_negative", sql`total_visit_count >= 0`),
    check("doctors_completed_visit_stage_range", sql`completed_visit_stage BETWEEN 0 AND 9`),
    check("doctors_primary_profile_domain", sql`primary_profile IS NULL OR primary_profile IN (${sql.raw(DOCTOR_PROFILE_SQL_LIST)})`),
    check("doctors_doctor_tier_domain", sql`doctor_tier IS NULL OR doctor_tier IN ('A', 'B', 'C')`),
    check("doctors_dravya_stage_domain", sql`dravya_stage IS NULL OR dravya_stage IN (${sql.raw(DRAVYA_STAGE_SQL_LIST)})`),
    check("doctors_code_format", sql`code ~ '${sql.raw(DOCTOR_CODE_PATTERN)}'`),
    // Approval-time stamping: a code exists exactly while the row is ACTIVE or INACTIVE.
    check("doctors_code_matches_status", sql`(status::text IN ('ACTIVE', 'INACTIVE')) = (code IS NOT NULL)`),
    check(
      "doctors_dob_range",
      sql`date_of_birth IS NULL OR date_of_birth BETWEEN DATE '1900-01-01' AND DATE '2100-01-01'`,
    ),
    check(
      "doctors_shared_pin_is_main_gate",
      sql`shared_pin_doctor_id IS NULL OR (facility_type = 'MAIN_GATE' AND shared_pin_doctor_id <> id)`,
    ),
    check(
      "doctors_active_is_approved",
      sql`status <> 'ACTIVE' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)`,
    ),
  ],
).enableRLS();

/**
 * A chemist has no facility type. Links live in doctor_chemist_links (0014); `linked_doctor_id` is a
 * trigger-maintained, read-only mirror of the chemist's best non-rejected link (NULL = independent chemist).
 */
export const chemists = pgTable(
  "chemists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // NULL until approval; stamped on the first transition to ACTIVE, immutable afterwards (see doctors.code).
    code: text("code").unique(),
    name: text("name").notNull(),
    ownerName: text("owner_name"),
    phone: text("phone"),
    email: text("email"),
    linkedDoctorId: uuid("linked_doctor_id").references(() => doctors.id, {
      onDelete: "set null",
    }),
    // Territory is derived via micro_areas.area_id, so a split moves chemists with their block.
    microAreaId: uuid("micro_area_id")
      .notNull()
      .references(() => microAreas.id, { onDelete: "restrict" }),
    address: text("address"),
    timings: text("timings"),
    // Upper-cased and trimmed; unique across non-rejected chemists.
    drugLicenseNumber: text("drug_license_number"),
    // Customer lifecycle (migration 0011). The ASM may set it while approving or flip NEW -> EXISTING later
    // ("Mark as Existing"); the chemists_customer_status trigger stamps converted_to_existing_at, never the client.
    customerStatus: text("customer_status").notNull().default("NEW"),
    convertedToExistingAt: timestamptz("converted_to_existing_at"),
    ...anchorColumns(),
    ...pinColumns(),
    status: entityStatusEnum("status").notNull().default("PENDING_APPROVAL"),
    submittedByRole: userRoleEnum("submitted_by_role").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamptz("approved_at"),
    rejectionReason: text("rejection_reason"),
    totalVisitCount: integer("total_visit_count").notNull().default(0),
    normalizedName: text("normalized_name").generatedAlwaysAs(
      sql`btrim(regexp_replace(lower(name), '[^[:alnum:]]+', ' ', 'g'))`,
    ),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("chemists_location_gist").using("gist", t.location),
    index("chemists_micro_area_status_idx").on(t.microAreaId, t.status),
    index("chemists_created_by_idx").on(t.createdBy),
    index("chemists_linked_doctor_idx").on(t.linkedDoctorId),
    uniqueIndex("chemists_micro_area_name_key")
      .on(t.microAreaId, t.normalizedName)
      .where(sql`status <> 'REJECTED'`),
    uniqueIndex("chemists_drug_license_key")
      .on(sql`(upper(btrim(drug_license_number)))`)
      .where(sql`status <> 'REJECTED' AND drug_license_number IS NOT NULL`),
    index("chemists_status_created_by_idx").on(t.status, t.createdBy),
    // Keyset listings: ORDER BY created_at DESC, id DESC, optionally within one micro area (migration 0026).
    index("chemists_micro_area_created_idx").on(t.microAreaId, t.createdAt.desc(), t.id.desc()),
    index("chemists_created_id_idx").on(t.createdAt.desc(), t.id.desc()),
    ...pinChecks("chemists"),
    ...anchorChecks("chemists"),
    check("chemists_total_visit_count_non_negative", sql`total_visit_count >= 0`),
    check("chemists_code_format", sql`code ~ '${sql.raw(CHEMIST_CODE_PATTERN)}'`),
    check("chemists_code_matches_status", sql`(status::text IN ('ACTIVE', 'INACTIVE')) = (code IS NOT NULL)`),
    check("chemists_customer_status_domain", sql`customer_status IN ('NEW', 'EXISTING')`),
    check(
      "chemists_converted_matches_status",
      sql`(customer_status = 'EXISTING') = (converted_to_existing_at IS NOT NULL)`,
    ),
    check(
      "chemists_drug_license_format",
      sql`drug_license_number IS NULL OR (drug_license_number = upper(btrim(drug_license_number)) AND length(drug_license_number) BETWEEN 3 AND 40)`,
    ),
    check(
      "chemists_active_is_approved",
      sql`status <> 'ACTIVE' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)`,
    ),
  ],
).enableRLS();

/** Append-only audit of every create / edit / approval decision on a doctor or chemist. */
export const entityApprovalLogs = pgTable(
  "entity_approval_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetType: targetTypeEnum("target_type").notNull(),
    doctorId: uuid("doctor_id").references(() => doctors.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id").references(() => chemists.id, { onDelete: "cascade" }),
    action: entityApprovalActionEnum("action").notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id),
    previousValues: jsonb("previous_values"),
    newValues: jsonb("new_values"),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (t) => [
    index("entity_approval_logs_doctor_idx").on(t.doctorId, t.createdAt),
    index("entity_approval_logs_chemist_idx").on(t.chemistId, t.createdAt),
    exactlyOneTarget("entity_approval_logs"),
  ],
).enableRLS();

/**
 * Same-RBM multi-clinic review (migration 0009). Rows exist only between doctors in Regions held by
 * one RBM; canonical order (doctor_a_id < doctor_b_id) makes the pair unique regardless of direction.
 * Readable by the owning RBM and, read-only, by their Senior Manager and the CEO; never by MR / ASM.
 */
export const doctorMatchReviews = pgTable(
  "doctor_match_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    rbmId: uuid("rbm_id")
      .notNull()
      .references(() => users.id),
    doctorAId: uuid("doctor_a_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    doctorBId: uuid("doctor_b_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    matchCriteria: doctorMatchCriteriaEnum("match_criteria").notNull(),
    status: doctorMatchStatusEnum("status").notNull().default("PENDING"),
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: timestamptz("decided_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("doctor_match_reviews_pair_key").on(t.doctorAId, t.doctorBId),
    index("doctor_match_reviews_rbm_idx").on(t.rbmId, t.status, t.createdAt.desc(), t.id.desc()),
    index("doctor_match_reviews_doctor_b_idx").on(t.doctorBId),
    check("doctor_match_reviews_canonical_order", sql`doctor_a_id < doctor_b_id`),
    check(
      "doctor_match_reviews_decision_consistency",
      sql`(status = 'PENDING') = (decided_by IS NULL AND decided_at IS NULL)`,
    ),
  ],
).enableRLS();

/**
 * Many-to-many tiered Doctor <-> Chemist links (migration 0014). Every tier is <= 200 m: the database
 * re-measures `distance_meters` from the two pins on every write (app_private.doctor_chemist_links_prepare).
 * At most one non-rejected link per pair and one ACTIVE PRIMARY per doctor; never for a dispensing doctor.
 * MR links start PENDING_APPROVAL and activate when both parties are approved (resolve_entity_links).
 */
export const doctorChemistLinks = pgTable(
  "doctor_chemist_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id")
      .notNull()
      .references(() => chemists.id, { onDelete: "cascade" }),
    linkTier: text("link_tier").notNull(),
    distanceMeters: doublePrecision("distance_meters").notNull(),
    status: text("status").notNull().default("PENDING_APPROVAL"),
    requestedBy: uuid("requested_by").references(() => users.id),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamptz("approved_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("doctor_chemist_links_one_open_per_pair")
      .on(t.doctorId, t.chemistId)
      .where(sql`status IN ('ACTIVE', 'PENDING_APPROVAL')`),
    uniqueIndex("doctor_chemist_links_one_active_primary")
      .on(t.doctorId)
      .where(sql`link_tier = 'PRIMARY' AND status = 'ACTIVE'`),
    index("doctor_chemist_links_doctor_idx").on(t.doctorId, t.status, t.linkTier),
    index("doctor_chemist_links_chemist_idx").on(t.chemistId, t.status, t.linkTier),
    check("doctor_chemist_links_tier_domain", sql`link_tier IN ('PRIMARY', 'SECONDARY', 'TERRITORY')`),
    check("doctor_chemist_links_status_domain", sql`status IN ('PENDING_APPROVAL', 'ACTIVE', 'REJECTED')`),
    check("doctor_chemist_links_distance_range", sql`distance_meters >= 0 AND distance_meters <= 200`),
    check("doctor_chemist_links_active_is_approved", sql`status <> 'ACTIVE' OR approved_at IS NOT NULL`),
  ],
).enableRLS();

/**
 * MR-requested Doctor <-> Chemist link awaiting the ASM (migrations 0013, 0014). The MR writes the two parties
 * and the tier; the database measures the distance; approval inserts the ACTIVE doctor_chemist_links row.
 */
export const entityLinkRequests = pgTable(
  "entity_link_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id")
      .notNull()
      .references(() => chemists.id, { onDelete: "cascade" }),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    status: text("status").notNull().default("PENDING_APPROVAL"),
    linkTier: text("link_tier").notNull().default("SECONDARY"),
    distanceMeters: doublePrecision("distance_meters"),
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: timestamptz("decided_at"),
    rejectionReason: text("rejection_reason"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("entity_link_requests_one_pending_per_pair")
      .on(t.doctorId, t.chemistId)
      .where(sql`status = 'PENDING_APPROVAL'`),
    index("entity_link_requests_chemist_idx")
      .on(t.chemistId)
      .where(sql`status = 'PENDING_APPROVAL'`),
    check("entity_link_requests_tier_domain", sql`link_tier IN ('PRIMARY', 'SECONDARY', 'TERRITORY')`),
    check(
      "entity_link_requests_distance_range",
      sql`distance_meters IS NULL OR (distance_meters >= 0 AND distance_meters <= 200)`,
    ),
    index("entity_link_requests_requester_idx").on(t.requestedBy, t.status, t.createdAt.desc(), t.id.desc()),
    index("entity_link_requests_doctor_idx")
      .on(t.doctorId)
      .where(sql`status = 'PENDING_APPROVAL'`),
    check("entity_link_requests_status_domain", sql`status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED')`),
    check(
      "entity_link_requests_decision_consistency",
      sql`(status = 'PENDING_APPROVAL') = (decided_by IS NULL AND decided_at IS NULL)`,
    ),
    check("entity_link_requests_rejection_has_reason", sql`status <> 'REJECTED' OR rejection_reason IS NOT NULL`),
  ],
).enableRLS();

/**
 * In-app notifications. Each user reads and marks read only their own rows; rows are written by
 * SECURITY DEFINER triggers and app_admin (never by a client-supplied recipient).
 */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    metadata: jsonb("metadata").notNull().default(sql`'{}'::jsonb`),
    readAt: timestamptz("read_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_user_created_idx").on(t.userId, t.createdAt.desc(), t.id.desc()),
    index("notifications_user_unread_idx").on(t.userId).where(sql`read_at IS NULL`),
    check("notifications_type_format", sql`type ~ '^[A-Z][A-Z_]*$'`),
    check("notifications_metadata_is_object", sql`jsonb_typeof(metadata) = 'object'`),
  ],
).enableRLS();

/**
 * Text-only MR <-> ASM direct messages (migration 0025). A conversation is every row between one unordered pair;
 * only the direct MR / ASM pair may write, only the recipient stamps read_at, and nobody deletes.
 * Closed to app_reporting, app_import_matcher and app_admin, and never copied into notifications.
 */
export const directMessages = pgTable(
  "direct_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    recipientId: uuid("recipient_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    body: text("body").notNull(),
    clientUuid: uuid("client_uuid"),
    readAt: timestamptz("read_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("direct_messages_pair_created_idx").on(
      sql`LEAST(sender_id, recipient_id)`,
      sql`GREATEST(sender_id, recipient_id)`,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index("direct_messages_unread_idx").on(t.recipientId, t.senderId).where(sql`read_at IS NULL`),
    uniqueIndex("direct_messages_sender_client_uuid_uidx").on(t.senderId, t.clientUuid).where(sql`client_uuid IS NOT NULL`),
    check("direct_messages_not_self", sql`sender_id <> recipient_id`),
    check("direct_messages_body_not_blank", sql`char_length(btrim(body)) BETWEEN 1 AND 2000`),
    check("direct_messages_body_max_length", sql`char_length(body) <= 2000`),
  ],
).enableRLS();

/* ========================================================================== */
/* 4. Routes & Visits                                                         */
/* ========================================================================== */

/** One MR route day inside an ASM weekly beat plan (Monday-anchored week). */
export const routePlans = pgTable(
  "route_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mrUserId: uuid("mr_user_id")
      .notNull()
      .references(() => users.id),
    plannedBy: uuid("planned_by")
      .notNull()
      .references(() => users.id),
    planDate: date("plan_date").notNull(),
    weekStartDate: date("week_start_date").notNull(),
    dayType: routeDayTypeEnum("day_type").notNull().default("WORKDAY"),
    status: routePlanStatusEnum("status").notNull().default("DRAFT"),
    isJointVisitDay: boolean("is_joint_visit_day").notNull().default(false),
    jointVisitAsmUserId: uuid("joint_visit_asm_user_id").references(() => users.id),
    publishedAt: timestamptz("published_at"),
    routeStartedAt: timestamptz("route_started_at"),
    navigationStartedAt: timestamptz("navigation_started_at"),
    routeEndedAt: timestamptz("route_ended_at"),
    /** MR's End Route note for the ASM (migration 0017). NULL when the 11:30 PM IST auto-close ended the route. */
    eodNote: text("eod_note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("route_plans_mr_date_key").on(t.mrUserId, t.planDate),
    index("route_plans_planner_week_idx").on(t.plannedBy, t.weekStartDate),
    check("route_plans_week_starts_monday", sql`extract(isodow FROM week_start_date) = 1`),
    check(
      "route_plans_date_in_week",
      sql`plan_date >= week_start_date AND plan_date < week_start_date + 7`,
    ),
    check(
      "route_plans_joint_visit_consistency",
      sql`(is_joint_visit_day = (joint_visit_asm_user_id IS NOT NULL)) AND (NOT is_joint_visit_day OR day_type = 'WORKDAY')`,
    ),
    check(
      "route_plans_leave_never_starts",
      sql`day_type = 'WORKDAY' OR (route_started_at IS NULL AND navigation_started_at IS NULL)`,
    ),
    check(
      "route_plans_published_consistency",
      sql`(status = 'PUBLISHED') = (published_at IS NOT NULL)`,
    ),
    check(
      "route_plans_lifecycle_order",
      sql`(navigation_started_at IS NULL OR route_started_at IS NOT NULL)
        AND (route_ended_at IS NULL OR (route_started_at IS NOT NULL AND route_ended_at >= route_started_at))`,
    ),
    check("route_plans_eod_note_length", sql`eod_note IS NULL OR length(btrim(eod_note)) BETWEEN 5 AND 2000`),
    check("route_plans_eod_note_needs_end", sql`eod_note IS NULL OR route_ended_at IS NOT NULL`),
  ],
).enableRLS();

/** ASM-set monthly POB and call targets for one MR (migration 0021). */
export const mrMonthlyTargets = pgTable(
  "mr_monthly_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mrUserId: uuid("mr_user_id")
      .notNull()
      .references(() => users.id),
    monthYear: text("month_year").notNull(),
    pobTarget: numeric("pob_target", { precision: 12, scale: 2 }).notNull().default("0"),
    doctorCallTarget: integer("doctor_call_target").notNull().default(0),
    chemistCallTarget: integer("chemist_call_target").notNull().default(0),
    setByUserId: uuid("set_by_user_id")
      .notNull()
      .references(() => users.id),
    /** Changes after the first set (migration 0027). app_request may UPDATE but never INSERT it. */
    editCount: smallint("edit_count").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("mr_monthly_targets_mr_month_key").on(t.mrUserId, t.monthYear),
    check("mr_monthly_targets_edit_count_check", sql`edit_count BETWEEN 0 AND 3`),
    check("mr_monthly_targets_month_year_format", sql`month_year ~ '^\\d{4}-(0[1-9]|1[0-2])$'`),
    check("mr_monthly_targets_pob_non_negative", sql`pob_target >= 0`),
    check("mr_monthly_targets_doctor_calls_non_negative", sql`doctor_call_target >= 0`),
    check("mr_monthly_targets_chemist_calls_non_negative", sql`chemist_call_target >= 0`),
  ],
).enableRLS();

/** A stop is one doctor (+ checked linked chemists) or one independent chemist; see route_stop_targets. */
export const routePlanStops = pgTable(
  "route_plan_stops",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    routePlanId: uuid("route_plan_id")
      .notNull()
      .references(() => routePlans.id, { onDelete: "cascade" }),
    sequence: smallint("sequence").notNull(),
    origin: stopOriginEnum("origin").notNull().default("ASM_PLANNED"),
    status: visitStatusEnum("status").notNull().default("PLANNED"),
    deviationStatus: deviationStatusEnum("deviation_status"),
    addedBy: uuid("added_by")
      .notNull()
      .references(() => users.id),
    clientUuid: uuid("client_uuid").unique(),
    arrivedAt: timestamptz("arrived_at"),
    completedAt: timestamptz("completed_at"),
    divertReason: text("divert_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Migration 0010 makes this DEFERRABLE INITIALLY IMMEDIATE (drizzle cannot express it) so a reorder
    // can swap positions: SET CONSTRAINTS route_plan_stops_plan_sequence_key DEFERRED inside the transaction.
    unique("route_plan_stops_plan_sequence_key").on(t.routePlanId, t.sequence),
    index("route_plan_stops_unapproved_idx")
      .on(t.routePlanId)
      .where(sql`deviation_status = 'UNAPPROVED_DEVIATION'`),
    check(
      "route_plan_stops_status_domain",
      sql`status IN ('PLANNED', 'ARRIVED', 'COMPLETED', 'MR_DIVERTED', 'EOD_AUTO_DIVERT')`,
    ),
    check(
      "route_plan_stops_deviation_only_for_ad_hoc",
      sql`(origin = 'MR_AD_HOC') = (deviation_status IS NOT NULL)`,
    ),
    check("route_plan_stops_sequence_positive", sql`sequence >= 1`),
    check(
      "route_plan_stops_divert_has_reason",
      sql`status <> 'MR_DIVERTED' OR divert_reason IS NOT NULL`,
    ),
  ],
).enableRLS();

/** Each doctor / chemist inside a stop; every target is finished independently. */
export const routeStopTargets = pgTable(
  "route_stop_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    routePlanStopId: uuid("route_plan_stop_id")
      .notNull()
      .references(() => routePlanStops.id, { onDelete: "cascade" }),
    targetType: targetTypeEnum("target_type").notNull(),
    doctorId: uuid("doctor_id").references(() => doctors.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id").references(() => chemists.id, { onDelete: "cascade" }),
    isLinkedChemist: boolean("is_linked_chemist").notNull().default(false),
    status: visitStatusEnum("status").notNull().default("PLANNED"),
    finishedAt: timestamptz("finished_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("route_stop_targets_stop_doctor_key").on(t.routePlanStopId, t.doctorId),
    unique("route_stop_targets_stop_chemist_key").on(t.routePlanStopId, t.chemistId),
    index("route_stop_targets_doctor_idx").on(t.doctorId),
    index("route_stop_targets_chemist_idx").on(t.chemistId),
    exactlyOneTarget("route_stop_targets"),
    check(
      "route_stop_targets_status_domain",
      sql`status IN ('PLANNED', 'ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET', 'MR_DIVERTED', 'LEFT_WITHOUT_SUBMIT', 'EOD_AUTO_DIVERT')`,
    ),
    check(
      "route_stop_targets_linked_chemist_type",
      sql`NOT is_linked_chemist OR target_type = 'CHEMIST'`,
    ),
    check(
      "route_stop_targets_finished_consistency",
      sql`(status = 'PLANNED') = (finished_at IS NULL)`,
    ),
  ],
).enableRLS();

/** The single closing record for a route stop target, ingested via POST /api/sync/batch. */
export const visits = pgTable(
  "visits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientUuid: uuid("client_uuid").notNull().unique(),
    mrUserId: uuid("mr_user_id")
      .notNull()
      .references(() => users.id),
    routePlanId: uuid("route_plan_id")
      .notNull()
      .references(() => routePlans.id, { onDelete: "cascade" }),
    routePlanStopId: uuid("route_plan_stop_id")
      .notNull()
      .references(() => routePlanStops.id, { onDelete: "cascade" }),
    routeStopTargetId: uuid("route_stop_target_id")
      .notNull()
      .unique()
      .references(() => routeStopTargets.id, { onDelete: "cascade" }),
    targetType: targetTypeEnum("target_type").notNull(),
    doctorId: uuid("doctor_id").references(() => doctors.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id").references(() => chemists.id, { onDelete: "cascade" }),
    status: visitStatusEnum("status").notNull(),
    met: boolean("met"),
    didNotMeetReason: text("did_not_meet_reason"),
    divertReason: text("divert_reason"),
    arrivedAt: timestamptz("arrived_at"),
    dwellCompletedAt: timestamptz("dwell_completed_at"),
    occurredAt: timestamptz("occurred_at").notNull(),
    recordedAt: timestamptz("recorded_at").notNull().defaultNow(),
    syncLagSeconds: integer("sync_lag_seconds"),
    timeOnSiteSeconds: integer("time_on_site_seconds"),
    sniperLatitude: doublePrecision("sniper_latitude"),
    sniperLongitude: doublePrecision("sniper_longitude"),
    sniperAccuracyMeters: real("sniper_accuracy_meters"),
    sniperDistanceMeters: real("sniper_distance_meters"),
    watermarkLatitude: doublePrecision("watermark_latitude"),
    watermarkLongitude: doublePrecision("watermark_longitude"),
    watermarkAccuracyMeters: real("watermark_accuracy_meters"),
    watermarkCapturedAt: timestamptz("watermark_captured_at"),
    pobLines: jsonb("pob_lines"),
    deviationStatus: deviationStatusEnum("deviation_status"),
    countsTowardKpi: boolean("counts_toward_kpi").notNull().default(true),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamptz("approved_at"),
    invalidatedAt: timestamptz("invalidated_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("visits_mr_occurred_idx").on(t.mrUserId, t.occurredAt),
    // Keyset listing across a subtree: ORDER BY occurred_at DESC, id DESC (migration 0011).
    index("visits_occurred_id_idx").on(t.occurredAt.desc(), t.id.desc()),
    index("visits_stop_idx").on(t.routePlanStopId),
    index("visits_route_plan_occurred_idx").on(t.routePlanId, t.occurredAt, t.id),
    index("visits_doctor_idx").on(t.doctorId, t.occurredAt),
    index("visits_chemist_idx").on(t.chemistId, t.occurredAt),
    index("visits_unapproved_idx")
      .on(t.routePlanId)
      .where(sql`deviation_status = 'UNAPPROVED_DEVIATION'`),
    exactlyOneTarget("visits"),
    check(
      "visits_status_domain",
      sql`status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET', 'MR_DIVERTED', 'LEFT_WITHOUT_SUBMIT', 'EOD_AUTO_DIVERT')`,
    ),
    check(
      "visits_submitted_means_met",
      sql`status NOT IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK') OR met IS TRUE`,
    ),
    check(
      "visits_did_not_meet_has_reason",
      sql`status <> 'DID_NOT_MEET' OR (met IS FALSE AND did_not_meet_reason IS NOT NULL)`,
    ),
    check(
      "visits_divert_has_reason",
      sql`status <> 'MR_DIVERTED' OR divert_reason IS NOT NULL`,
    ),
    check(
      "visits_on_site_has_sniper_fix",
      sql`status <> 'ON_SITE' OR (sniper_latitude IS NOT NULL AND sniper_longitude IS NOT NULL AND sniper_accuracy_meters IS NOT NULL)`,
    ),
    check(
      "visits_watermark_submit_has_watermark",
      sql`status <> 'SUBMITTED_VIA_WATERMARK' OR (watermark_latitude IS NOT NULL AND watermark_longitude IS NOT NULL AND watermark_accuracy_meters IS NOT NULL AND watermark_captured_at IS NOT NULL)`,
    ),
    check(
      "visits_did_not_meet_has_gps_proof",
      sql`status <> 'DID_NOT_MEET' OR sniper_latitude IS NOT NULL OR watermark_latitude IS NOT NULL`,
    ),
    check(
      "visits_approval_consistency",
      sql`COALESCE(deviation_status IN ('APPROVED', 'REJECTED'), false) = (approved_by IS NOT NULL AND approved_at IS NOT NULL)`,
    ),
    check(
      "visits_invalidated_consistency",
      sql`COALESCE(deviation_status = 'INVALIDATED', false) = (invalidated_at IS NOT NULL)`,
    ),
  ],
).enableRLS();

/**
 * Shelf Stock Check master catalog (migration 0011, clinical columns in 0023). Read by every ACTIVE user;
 * written only by the CEO. Retired products are hidden via is_active, never deleted.
 * `image_url` is a small pack photo supplied later by the admin portal. Mobile is read-only.
 */
export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    packaging: text("packaging").notNull(),
    // Migration 0018: catalog category and the competitor brand presets offered for V3_Q1 / the chemist audit.
    category: text("category").notNull().default("General"),
    defaultCompetitors: jsonb("default_competitors").notNull().default(sql`'[]'::jsonb`),
    isActive: boolean("is_active").notNull().default(true),
    // Migration 0023: structured Dravya Healthcare catalog. Nullable copy stays empty until filled.
    productCode: text("product_code"),
    dosageForm: text("dosage_form"),
    therapyArea: text("therapy_area"),
    secondaryTherapyAreas: text("secondary_therapy_areas").array().notNull().default(sql`'{}'::text[]`),
    composition: text("composition"),
    tagline: text("tagline"),
    highlights: text("highlights").array().notNull().default(sql`'{}'::text[]`),
    indications: jsonb("indications").notNull().default(sql`'[]'::jsonb`),
    specialtyPitches: jsonb("specialty_pitches").notNull().default(sql`'[]'::jsonb`),
    usageDirections: text("usage_directions"),
    imageUrl: text("image_url"),
    displayOrder: integer("display_order").notNull().default(100),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("products_name_packaging_key").on(t.name, t.packaging),
    uniqueIndex("products_product_code_key").on(t.productCode).where(sql`product_code IS NOT NULL`),
    check("products_category_length", sql`length(btrim(category)) BETWEEN 1 AND 120`),
    check(
      "products_default_competitors_shape",
      sql`jsonb_typeof(default_competitors) = 'array' AND jsonb_array_length(default_competitors) <= 20`,
    ),
    check("products_indications_array", sql`jsonb_typeof(indications) = 'array'`),
    check("products_specialty_pitches_array", sql`jsonb_typeof(specialty_pitches) = 'array'`),
    check("products_display_order_non_negative", sql`display_order >= 0`),
    check("products_product_code_length", sql`product_code IS NULL OR length(btrim(product_code)) BETWEEN 2 AND 32`),
  ],
).enableRLS();

/**
 * Section B (Shelf Stock Check) rows of a closing visit: a met visit or a DID_NOT_MEET on a Chemist /
 * Dispensing Doctor. Append-only; kept apart from `visits.pob_lines` (POB is an order, shelf stock is a count).
 */
export const visitStockChecks = pgTable(
  "visit_stock_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    visitId: uuid("visit_id")
      .notNull()
      .references(() => visits.id, { onDelete: "cascade" }),
    doctorId: uuid("doctor_id").references(() => doctors.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id").references(() => chemists.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    occurredAt: timestamptz("occurred_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("visit_stock_checks_visit_product_key").on(t.visitId, t.productId),
    // Stock History tab: chronological shelf counts per chemist / dispensing doctor and product.
    index("visit_stock_checks_chemist_idx").on(t.chemistId, t.productId, t.occurredAt),
    index("visit_stock_checks_doctor_idx").on(t.doctorId, t.productId, t.occurredAt),
    check("visit_stock_checks_quantity_positive", sql`quantity > 0`),
    check(
      "visit_stock_checks_exactly_one_party",
      sql`(doctor_id IS NOT NULL AND chemist_id IS NULL) OR (chemist_id IS NOT NULL AND doctor_id IS NULL)`,
    ),
  ],
).enableRLS();

/* ========================================================================== */
/* 4b. Step 4.5 structured visit execution (migration 0018)                   */
/* ========================================================================== */

const qualityMultiplier = () => numeric("quality_multiplier_q", { precision: 4, scale: 3 }).notNull().default("1.000");
const jsonArray = (name: string) => jsonb(name).notNull().default(sql`'[]'::jsonb`);

/**
 * One doctor visit outcome: the Core Block of a MET visit, or a Did Not Meet record. Idempotent on client_event_id
 * (the sync item's client_uuid). Quality flags are one-way for the request path (app_private.quality_flags_one_way).
 */
export const doctorVisitLogs = pgTable(
  "doctor_visit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientEventId: text("client_event_id").notNull().unique("doctor_visit_logs_client_event_id_key"),
    routePlanId: uuid("route_plan_id")
      .notNull()
      .references(() => routePlans.id, { onDelete: "cascade" }),
    routeTargetId: uuid("route_target_id").references(() => routeStopTargets.id, { onDelete: "set null" }),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    mrId: uuid("mr_id")
      .notNull()
      .references(() => users.id),
    visitStage: integer("visit_stage").notNull(),
    outcome: text("outcome").notNull(),
    didNotMeetReasonCode: text("did_not_meet_reason_code"),
    didNotMeetNote: text("did_not_meet_note"),
    isJointVisit: boolean("is_joint_visit").notNull().default(false),
    timeSpent: text("time_spent"),
    evidenceLadder: integer("evidence_ladder"),
    productsDetailedIds: jsonArray("products_detailed_ids"),
    samplesGiven: jsonArray("samples_given"),
    dispensingPobAmountInr: integer("dispensing_pob_amount_inr"),
    nextStepAgreed: text("next_step_agreed"),
    visit9AgreesProfile: boolean("visit9_agrees_profile"),
    visit9DisputeReason: text("visit9_dispute_reason"),
    privateNote: text("private_note"),
    formOpenedAt: timestamptz("form_opened_at"),
    formSubmittedAt: timestamptz("form_submitted_at"),
    formDurationSec: integer("form_duration_sec"),
    qualityMultiplierQ: qualityMultiplier(),
    isQuarantined: boolean("is_quarantined").notNull().default(false),
    quarantineReasons: jsonArray("quarantine_reasons"),
    // Joint Visit ASM verification (migrations 0019 / 0020): a MET joint visit is born PENDING_ASM (EXPIRED_SOLO when
    // synced after the window) by the INSERT trigger; only the route's joint ASM moves it once to VERIFIED /
    // ASM_AWAY_CONFIRMED / SOLO_FALLBACK / ASM_DISPUTED / EXPIRED_SOLO (app_private.doctor_visit_logs_asm_verification).
    // app_request may write but never SELECT these columns (0020 column lock).
    asmVerifiedStatus: text("asm_verified_status").notNull().default("NOT_APPLICABLE"),
    asmVerifiedBy: uuid("asm_verified_by").references(() => users.id),
    asmVerifiedAt: timestamptz("asm_verified_at"),
    asmDistanceM: integer("asm_distance_m"),
    asmWithinRadius: boolean("asm_within_radius"),
    asmRadiusLimitM: integer("asm_radius_limit_m"),
    asmDisputeReasonCode: text("asm_dispute_reason_code"),
    asmDisputeNote: text("asm_dispute_note"),
    createdAt: createdAt(),
  },
  (t) => [
    index("doctor_visit_logs_doctor_idx").on(t.doctorId, t.createdAt),
    index("doctor_visit_logs_mr_stage_idx").on(t.mrId, t.visitStage, t.formSubmittedAt),
    index("doctor_visit_logs_mr_created_idx").on(t.mrId, t.createdAt),
    index("doctor_visit_logs_route_plan_idx").on(t.routePlanId),
    index("doctor_visit_logs_route_target_idx").on(t.routeTargetId),
    check(
      "doctor_visit_logs_asm_status_domain",
      sql`asm_verified_status IN ('NOT_APPLICABLE', 'PENDING_ASM', 'VERIFIED', 'ASM_AWAY_CONFIRMED', 'SOLO_FALLBACK', 'EXPIRED_SOLO', 'ASM_DISPUTED')`,
    ),
    check(
      "doctor_visit_logs_asm_only_on_met_joint",
      sql`asm_verified_status = 'NOT_APPLICABLE' OR (outcome = 'MET' AND is_joint_visit)`,
    ),
    check(
      "doctor_visit_logs_asm_decision_stamped",
      sql`(asm_verified_status IN ('VERIFIED', 'ASM_AWAY_CONFIRMED', 'SOLO_FALLBACK', 'ASM_DISPUTED')) = (asm_verified_by IS NOT NULL AND asm_verified_at IS NOT NULL)`,
    ),
    check(
      "doctor_visit_logs_asm_undecided_unmeasured",
      sql`asm_verified_status NOT IN ('NOT_APPLICABLE', 'PENDING_ASM', 'EXPIRED_SOLO') OR asm_distance_m IS NULL`,
    ),
    check("doctor_visit_logs_asm_distance_non_negative", sql`asm_distance_m IS NULL OR asm_distance_m >= 0`),
    check("doctor_visit_logs_asm_radius_range", sql`asm_radius_limit_m IS NULL OR asm_radius_limit_m BETWEEN 25 AND 5000`),
    check("doctor_visit_logs_asm_measured_together", sql`(asm_distance_m IS NULL) = (asm_radius_limit_m IS NULL)`),
    check(
      "doctor_visit_logs_asm_within_matches_distance",
      sql`asm_within_radius IS NOT DISTINCT FROM (asm_distance_m <= asm_radius_limit_m)`,
    ),
    check(
      "doctor_visit_logs_asm_presence_measured",
      sql`asm_verified_status NOT IN ('VERIFIED', 'ASM_AWAY_CONFIRMED') OR asm_distance_m IS NOT NULL`,
    ),
    check("doctor_visit_logs_asm_verified_within", sql`asm_verified_status <> 'VERIFIED' OR asm_within_radius`),
    check("doctor_visit_logs_asm_away_outside", sql`asm_verified_status <> 'ASM_AWAY_CONFIRMED' OR NOT asm_within_radius`),
    check(
      "doctor_visit_logs_asm_dispute_reason_domain",
      sql`asm_dispute_reason_code IS NULL OR (asm_verified_status = 'ASM_DISPUTED' AND asm_dispute_reason_code IN ('DOCTOR_NOT_MET', 'MET_STAFF_ONLY', 'CLINIC_CLOSED', 'BLIND_OR_FAKE_ANSWERS', 'WRONG_DOCTOR_OR_CLINIC', 'FAKE_POB_OR_SAMPLE'))`,
    ),
    check(
      "doctor_visit_logs_asm_dispute_note_shape",
      sql`asm_dispute_note IS NULL OR (asm_verified_status = 'ASM_DISPUTED' AND char_length(asm_dispute_note) BETWEEN 1 AND 500)`,
    ),
    check(
      "doctor_visit_logs_asm_disputed_quarantined",
      sql`asm_verified_status <> 'ASM_DISPUTED' OR (is_quarantined AND quality_multiplier_q = 0)`,
    ),
    check("doctor_visit_logs_outcome_domain", sql`outcome IN ('MET', 'NOT_AVAILABLE', 'MET_STAFF_ONLY', 'REFUSED_TO_MEET')`),
    check("doctor_visit_logs_visit_stage_range", sql`visit_stage BETWEEN 1 AND 10`),
    check(
      "doctor_visit_logs_time_spent_domain",
      sql`time_spent IS NULL OR time_spent IN ('UNDER_1_MIN', 'ONE_TO_THREE_MIN', 'THREE_TO_FIVE_MIN', 'OVER_5_MIN')`,
    ),
    check("doctor_visit_logs_evidence_ladder_range", sql`evidence_ladder IS NULL OR evidence_ladder BETWEEN 0 AND 4`),
    check(
      "doctor_visit_logs_met_has_core_block",
      sql`outcome <> 'MET' OR (time_spent IS NOT NULL AND evidence_ladder IS NOT NULL AND next_step_agreed IS NOT NULL)`,
    ),
    check("doctor_visit_logs_did_not_meet_has_reason", sql`outcome = 'MET' OR did_not_meet_reason_code IS NOT NULL`),
    check("doctor_visit_logs_refused_is_ladder_zero", sql`outcome <> 'REFUSED_TO_MEET' OR evidence_ladder = 0`),
    check("doctor_visit_logs_pob_non_negative", sql`dispensing_pob_amount_inr IS NULL OR dispensing_pob_amount_inr >= 0`),
    check("doctor_visit_logs_duration_non_negative", sql`form_duration_sec IS NULL OR form_duration_sec >= 0`),
    check("doctor_visit_logs_q_range", sql`quality_multiplier_q BETWEEN 0 AND 1`),
    check(
      "doctor_visit_logs_json_arrays",
      sql`jsonb_typeof(products_detailed_ids) = 'array' AND jsonb_typeof(samples_given) = 'array' AND jsonb_typeof(quarantine_reasons) = 'array'`,
    ),
  ],
).enableRLS();

/** The five normalized answers of a MET profiling visit (stages 1..9). */
export const doctorVisitAnswers = pgTable(
  "doctor_visit_answers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    visitLogId: uuid("visit_log_id")
      .notNull()
      .references(() => doctorVisitLogs.id, { onDelete: "cascade" }),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    mrId: uuid("mr_id")
      .notNull()
      .references(() => users.id),
    visitStage: integer("visit_stage").notNull(),
    questionCode: text("question_code").notNull(),
    optionCode: text("option_code").notNull(),
    otherText: text("other_text"),
    sourceTag: text("source_tag").notNull(),
    sourceWeightS: numeric("source_weight_s", { precision: 4, scale: 3 }).notNull(),
    qualityMultiplierQ: qualityMultiplier(),
    isQuarantined: boolean("is_quarantined").notNull().default(false),
    conflictCodes: jsonArray("conflict_codes"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("doctor_visit_answers_log_question_key").on(t.visitLogId, t.questionCode),
    index("doctor_visit_answers_doctor_question_idx").on(t.doctorId, t.questionCode, t.createdAt),
    index("doctor_visit_answers_mr_created_idx").on(t.mrId, t.createdAt),
    check("doctor_visit_answers_visit_stage_range", sql`visit_stage BETWEEN 1 AND 9`),
    check("doctor_visit_answers_question_code_format", sql`question_code ~ '^V[1-9]_Q[1-5]$'`),
    check(
      "doctor_visit_answers_source_tag_domain",
      sql`source_tag IN ('SAW_MYSELF', 'DOCTOR_SAID', 'CHEMIST_STAFF', 'MY_IMPRESSION', 'NOT_OBSERVED')`,
    ),
    check("doctor_visit_answers_weight_range", sql`source_weight_s BETWEEN 0 AND 1`),
    check("doctor_visit_answers_q_range", sql`quality_multiplier_q BETWEEN 0 AND 1`),
    check("doctor_visit_answers_conflicts_is_array", sql`jsonb_typeof(conflict_codes) = 'array'`),
  ],
).enableRLS();

/* ========================================================================== */
/* 4c. Step 5A trust-weighted scoring (migration 0019)                        */
/* ========================================================================== */

/** MR reliability R over the rolling 60-day window. Written only by the scoring engine (app_admin). */
export const mrReliabilityScores = pgTable(
  "mr_reliability_scores",
  {
    mrId: uuid("mr_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    reliabilityR: numeric("reliability_r", { precision: 4, scale: 3 }).notNull().default("0.700"),
    totalVisitsEvaluated: integer("total_visits_evaluated").notNull().default(0),
    speedTapCount: integer("speed_tap_count").notNull().default(0),
    cloneCount: integer("clone_count").notNull().default(0),
    contradictionCount: integer("contradiction_count").notNull().default(0),
    cv2MismatchCount: integer("cv2_mismatch_count").notNull().default(0),
    chemistCorroboratedCount: integer("chemist_corroborated_count").notNull().default(0),
    jointVerifiedCount: integer("joint_verified_count").notNull().default(0),
    jointDisputedCount: integer("joint_disputed_count").notNull().default(0),
    breakdownJson: jsonb("breakdown_json").notNull().default(sql`'{}'::jsonb`),
    computedAt: timestamptz("computed_at").notNull().defaultNow(),
  },
  () => [
    check("mr_reliability_scores_r_range", sql`reliability_r BETWEEN 0.2 AND 1`),
    check(
      "mr_reliability_scores_counts_non_negative",
      sql`total_visits_evaluated >= 0 AND speed_tap_count >= 0 AND clone_count >= 0 AND contradiction_count >= 0
        AND cv2_mismatch_count >= 0 AND chemist_corroborated_count >= 0 AND joint_verified_count >= 0 AND joint_disputed_count >= 0`,
    ),
    check("mr_reliability_scores_breakdown_is_object", sql`jsonb_typeof(breakdown_json) = 'object'`),
  ],
).enableRLS();

/** Latest profile decision per doctor. Written only by the scoring engine; mirrored onto doctors by trigger. */
export const doctorProfileSnapshots = pgTable(
  "doctor_profile_snapshots",
  {
    doctorId: uuid("doctor_id")
      .primaryKey()
      .references(() => doctors.id, { onDelete: "cascade" }),
    primaryProfile: text("primary_profile"),
    secondaryProfile: text("secondary_profile"),
    confidence: text("confidence").notNull(),
    hysteresisState: text("hysteresis_state").notNull().default("NONE"),
    profileScoresJson: jsonb("profile_scores_json").notNull().default(sql`'{}'::jsonb`),
    tier: text("tier").notNull().default("B"),
    dravyaStage: text("dravya_stage").notNull().default("UNAWARE"),
    effectiveAnswerCount: integer("effective_answer_count").notNull().default(0),
    distinctStageCount: integer("distinct_stage_count").notNull().default(0),
    totalEffectiveWeight: numeric("total_effective_weight", { precision: 8, scale: 3 }).notNull().default("0"),
    computedAt: timestamptz("computed_at").notNull().defaultNow(),
  },
  () => [
    check(
      "doctor_profile_snapshots_primary_domain",
      sql`primary_profile IS NULL OR primary_profile IN (${sql.raw(DOCTOR_PROFILE_SQL_LIST)})`,
    ),
    check(
      "doctor_profile_snapshots_secondary_domain",
      sql`secondary_profile IS NULL OR secondary_profile IN (${sql.raw(DOCTOR_PROFILE_SQL_LIST)})`,
    ),
    check(
      "doctor_profile_snapshots_secondary_needs_primary",
      sql`secondary_profile IS NULL OR (primary_profile IS NOT NULL AND secondary_profile <> primary_profile)`,
    ),
    check("doctor_profile_snapshots_confidence_domain", sql`confidence IN ('INSUFFICIENT_DATA', 'EMERGING', 'ESTABLISHED')`),
    check("doctor_profile_snapshots_insufficient_has_no_primary", sql`confidence <> 'INSUFFICIENT_DATA' OR primary_profile IS NULL`),
    check(
      "doctor_profile_snapshots_hysteresis_domain",
      sql`hysteresis_state IN ('NONE', 'ENTERED', 'RETAINED', 'SWITCHED', 'DROPPED')`,
    ),
    check("doctor_profile_snapshots_tier_domain", sql`tier IN ('A', 'B', 'C')`),
    check("doctor_profile_snapshots_stage_domain", sql`dravya_stage IN (${sql.raw(DRAVYA_STAGE_SQL_LIST)})`),
    check(
      "doctor_profile_snapshots_counts_non_negative",
      sql`effective_answer_count >= 0 AND distinct_stage_count BETWEEN 0 AND 9 AND total_effective_weight >= 0`,
    ),
    check("doctor_profile_snapshots_scores_is_object", sql`jsonb_typeof(profile_scores_json) = 'object'`),
  ],
).enableRLS();

/**
 * Integrity red flags about an ASM for their RBM / Senior Manager (never the MR, the ASM or the CEO).
 * Written only by app_private.doctor_visit_logs_asm_outcome (e.g. a Joint Visit confirmed from outside the radius).
 */
export const rbmIntegrityAlerts = pgTable(
  "rbm_integrity_alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    alertType: text("alert_type").notNull(),
    visitLogId: uuid("visit_log_id")
      .notNull()
      .references(() => doctorVisitLogs.id, { onDelete: "cascade" }),
    asmUserId: uuid("asm_user_id")
      .notNull()
      .references(() => users.id),
    mrUserId: uuid("mr_user_id")
      .notNull()
      .references(() => users.id),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    asmDistanceM: integer("asm_distance_m").notNull(),
    radiusLimitM: integer("radius_limit_m").notNull(),
    status: text("status").notNull().default("OPEN"),
    detailsJson: jsonb("details_json").notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    unique("rbm_integrity_alerts_visit_type_key").on(t.visitLogId, t.alertType),
    index("rbm_integrity_alerts_status_created_idx").on(t.status, t.createdAt),
    index("rbm_integrity_alerts_asm_idx").on(t.asmUserId, t.createdAt),
    index("rbm_integrity_alerts_mr_idx").on(t.mrUserId, t.createdAt),
    check("rbm_integrity_alerts_type_domain", sql`alert_type IN ('ASM_AWAY_JOINT_CONFIRM')`),
    check("rbm_integrity_alerts_status_domain", sql`status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')`),
    check("rbm_integrity_alerts_distance_range", sql`asm_distance_m >= 0 AND radius_limit_m > 0`),
    check("rbm_integrity_alerts_details_is_object", sql`jsonb_typeof(details_json) = 'object'`),
  ],
).enableRLS();

/** One chemist visit outcome: the Core Audit of a MET visit, or a Did Not Meet record. */
export const chemistVisitAudits = pgTable(
  "chemist_visit_audits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientEventId: text("client_event_id").notNull().unique("chemist_visit_audits_client_event_id_key"),
    routePlanId: uuid("route_plan_id")
      .notNull()
      .references(() => routePlans.id, { onDelete: "cascade" }),
    routeTargetId: uuid("route_target_id").references(() => routeStopTargets.id, { onDelete: "set null" }),
    chemistId: uuid("chemist_id")
      .notNull()
      .references(() => chemists.id, { onDelete: "cascade" }),
    mrId: uuid("mr_id")
      .notNull()
      .references(() => users.id),
    outcome: text("outcome").notNull(),
    didNotMeetReasonCode: text("did_not_meet_reason_code"),
    didNotMeetNote: text("did_not_meet_note"),
    topCompetitorBrand: text("top_competitor_brand"),
    competitorIssue: text("competitor_issue"),
    dravyaCounterIssue: text("dravya_counter_issue"),
    pobAmountInr: integer("pob_amount_inr"),
    pobAttributedDoctorIds: jsonArray("pob_attributed_doctor_ids"),
    privateNote: text("private_note"),
    formOpenedAt: timestamptz("form_opened_at"),
    formSubmittedAt: timestamptz("form_submitted_at"),
    formDurationSec: integer("form_duration_sec"),
    qualityMultiplierQ: qualityMultiplier(),
    isQuarantined: boolean("is_quarantined").notNull().default(false),
    quarantineReasons: jsonArray("quarantine_reasons"),
    createdAt: createdAt(),
  },
  (t) => [
    index("chemist_visit_audits_chemist_idx").on(t.chemistId, t.createdAt),
    index("chemist_visit_audits_mr_idx").on(t.mrId, t.createdAt),
    index("chemist_visit_audits_route_target_idx").on(t.routeTargetId),
    index("chemist_visit_audits_route_plan_idx").on(t.routePlanId),
    check("chemist_visit_audits_outcome_domain", sql`outcome IN ('MET', 'DID_NOT_MEET')`),
    check(
      "chemist_visit_audits_met_has_core_audit",
      sql`outcome <> 'MET' OR (top_competitor_brand IS NOT NULL AND competitor_issue IS NOT NULL AND dravya_counter_issue IS NOT NULL)`,
    ),
    check("chemist_visit_audits_did_not_meet_has_reason", sql`outcome <> 'DID_NOT_MEET' OR did_not_meet_reason_code IS NOT NULL`),
    check(
      "chemist_visit_audits_competitor_issue_domain",
      sql`competitor_issue IS NULL OR competitor_issue IN ('NONE', 'STOCK_OUT', 'PRICE_HIKE', 'SLOW_MOVING')`,
    ),
    check(
      "chemist_visit_audits_counter_issue_domain",
      sql`dravya_counter_issue IS NULL OR dravya_counter_issue IN ('NONE', 'DISTRIBUTOR_DELAY', 'SUBSTITUTION_REQUEST')`,
    ),
    check("chemist_visit_audits_pob_non_negative", sql`pob_amount_inr IS NULL OR pob_amount_inr >= 0`),
    check("chemist_visit_audits_duration_non_negative", sql`form_duration_sec IS NULL OR form_duration_sec >= 0`),
    check("chemist_visit_audits_q_range", sql`quality_multiplier_q BETWEEN 0 AND 1`),
    check(
      "chemist_visit_audits_json_arrays",
      sql`jsonb_typeof(pob_attributed_doctor_ids) = 'array' AND jsonb_typeof(quarantine_reasons) = 'array'`,
    ),
  ],
).enableRLS();

/** What the chemist sees of each linked doctor's Dravya prescriptions during one audit. */
export const chemistDoctorRcpa = pgTable(
  "chemist_doctor_rcpa",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chemistAuditId: uuid("chemist_audit_id")
      .notNull()
      .references(() => chemistVisitAudits.id, { onDelete: "cascade" }),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    writesDravya: text("writes_dravya").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("chemist_doctor_rcpa_audit_doctor_key").on(t.chemistAuditId, t.doctorId),
    index("chemist_doctor_rcpa_doctor_idx").on(t.doctorId),
    check("chemist_doctor_rcpa_writes_dravya_domain", sql`writes_dravya IN ('REGULARLY', 'SOMETIMES', 'NOT_SEEN', 'DONT_KNOW')`),
  ],
).enableRLS();

/** Shelf stock rows of a chemist audit, or of a dispensing doctor's clinic (exactly one parent). */
export const chemistShelfStocks = pgTable(
  "chemist_shelf_stocks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chemistAuditId: uuid("chemist_audit_id").references(() => chemistVisitAudits.id, { onDelete: "cascade" }),
    doctorVisitLogId: uuid("doctor_visit_log_id").references(() => doctorVisitLogs.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    status: text("status").notNull(),
    shelfUnits: integer("shelf_units"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("chemist_shelf_stocks_audit_product_key").on(t.chemistAuditId, t.productId),
    unique("chemist_shelf_stocks_log_product_key").on(t.doctorVisitLogId, t.productId),
    check("chemist_shelf_stocks_exactly_one_parent", sql`num_nonnulls(chemist_audit_id, doctor_visit_log_id) = 1`),
    check("chemist_shelf_stocks_status_domain", sql`status IN ('IN_STOCK', 'LOW', 'OUT_OF_STOCK', 'NEVER_STOCKED')`),
    check("chemist_shelf_stocks_units_range", sql`shelf_units IS NULL OR shelf_units BETWEEN 0 AND 10000`),
  ],
).enableRLS();

/** CEO-managed chemist Launch Surveys (written by app_admin only). `area_ids` is a JSON array of Area UUIDs. */
export const launchSurveys = pgTable(
  "launch_surveys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    productName: text("product_name").notNull(),
    categoryName: text("category_name").notNull(),
    areaIds: jsonArray("area_ids"),
    startsAt: timestamptz("starts_at").notNull(),
    endsAt: timestamptz("ends_at").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    index("launch_surveys_active_idx").on(t.isActive, t.endsAt),
    check("launch_surveys_window_order", sql`ends_at > starts_at`),
    check("launch_surveys_area_ids_is_array", sql`jsonb_typeof(area_ids) = 'array'`),
  ],
).enableRLS();

/** One Launch Survey answer per survey and chemist, captured inside a chemist audit. */
export const chemistSurveyResponses = pgTable(
  "chemist_survey_responses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    surveyId: uuid("survey_id")
      .notNull()
      .references(() => launchSurveys.id, { onDelete: "cascade" }),
    chemistAuditId: uuid("chemist_audit_id")
      .notNull()
      .references(() => chemistVisitAudits.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id")
      .notNull()
      .references(() => chemists.id, { onDelete: "cascade" }),
    categoryMovement: text("category_movement").notNull(),
    leadingBrand: text("leading_brand").notNull(),
    salesDriver: text("sales_driver").notNull(),
    stockingInterest: text("stocking_interest").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("chemist_survey_responses_survey_chemist_key").on(t.surveyId, t.chemistId),
    check("chemist_survey_responses_movement_domain", sql`category_movement IN ('FAST_MOVING', 'MODERATE', 'SLOW', 'NO_DEMAND')`),
    check("chemist_survey_responses_driver_domain", sql`sales_driver IN ('DOCTOR_RX', 'CHEMIST_PUSH', 'BOTH')`),
    check(
      "chemist_survey_responses_interest_domain",
      sql`stocking_interest IN ('READY_NOW', 'IF_DOCTOR_PRESCRIBES', 'NEEDS_SCHEME', 'NOT_INTERESTED')`,
    ),
  ],
).enableRLS();

/* ========================================================================== */
/* 5. Questionnaires & AI                                                     */
/* ========================================================================== */

export const questionBank = pgTable(
  "question_bank",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetType: targetTypeEnum("target_type").notNull(),
    layer: smallint("layer").notNull().default(1),
    visitNumber: smallint("visit_number").notNull(),
    questionKey: text("question_key").notNull(),
    questionText: text("question_text").notNull(),
    questionType: questionTypeEnum("question_type").notNull(),
    options: jsonb("options").notNull().default(sql`'[]'::jsonb`),
    allowOther: boolean("allow_other").notNull().default(true),
    isRequired: boolean("is_required").notNull().default(true),
    sortOrder: smallint("sort_order").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("question_bank_prefetch_idx").on(
      t.targetType,
      t.layer,
      t.visitNumber,
      t.isActive,
      t.sortOrder,
    ),
    unique("question_bank_target_key").on(t.targetType, t.questionKey),
    check("question_bank_layer_range", sql`layer BETWEEN 1 AND 3`),
    check("question_bank_visit_number_range", sql`visit_number BETWEEN 1 AND 9`),
    check("question_bank_options_is_array", sql`jsonb_typeof(options) = 'array'`),
  ],
).enableRLS();

/** Phase 2: pre-cached AI pitches. Empty in Phase 1. */
export const aiPitches = pgTable(
  "ai_pitches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetType: targetTypeEnum("target_type").notNull(),
    doctorId: uuid("doctor_id").references(() => doctors.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id").references(() => chemists.id, { onDelete: "cascade" }),
    mrUserId: uuid("mr_user_id")
      .notNull()
      .references(() => users.id),
    routePlanStopId: uuid("route_plan_stop_id")
      .notNull()
      .references(() => routePlanStops.id, { onDelete: "cascade" }),
    lastVisitSummary: text("last_visit_summary"),
    pitchContent: jsonb("pitch_content").notNull(),
    unlockedAt: timestamptz("unlocked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("ai_pitches_stop_idx").on(t.routePlanStopId),
    index("ai_pitches_mr_idx").on(t.mrUserId, t.createdAt),
    exactlyOneTarget("ai_pitches"),
  ],
).enableRLS();

/** Frozen per-visit form snapshot so question_bank edits never alter in-flight or historical forms. */
export const questionnaireInstances = pgTable(
  "questionnaire_instances",
  {
    // Client-generated when created offline for an ad-hoc stop.
    id: uuid("id").primaryKey().defaultRandom(),
    targetType: targetTypeEnum("target_type").notNull(),
    doctorId: uuid("doctor_id").references(() => doctors.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id").references(() => chemists.id, { onDelete: "cascade" }),
    mrUserId: uuid("mr_user_id")
      .notNull()
      .references(() => users.id),
    routePlanStopId: uuid("route_plan_stop_id")
      .notNull()
      .references(() => routePlanStops.id, { onDelete: "cascade" }),
    visitId: uuid("visit_id")
      .unique()
      .references(() => visits.id, { onDelete: "set null" }),
    visitNumber: smallint("visit_number").notNull(),
    sourceType: questionnaireSourceTypeEnum("source_type").notNull(),
    questionsSnapshot: jsonb("questions_snapshot").notNull(),
    aiPitchId: uuid("ai_pitch_id").references(() => aiPitches.id, { onDelete: "set null" }),
    generalNote: text("general_note"),
    status: questionnaireStatusEnum("status").notNull().default("PENDING"),
    createdAt: createdAt(),
    submittedAt: timestamptz("submitted_at"),
  },
  (t) => [
    unique("questionnaire_instances_stop_target_key")
      .on(t.routePlanStopId, t.doctorId, t.chemistId)
      .nullsNotDistinct(),
    index("questionnaire_instances_doctor_idx").on(t.doctorId, t.status),
    index("questionnaire_instances_chemist_idx").on(t.chemistId, t.status),
    index("questionnaire_instances_mr_idx").on(t.mrUserId, t.createdAt),
    exactlyOneTarget("questionnaire_instances"),
    check("questionnaire_instances_visit_number_positive", sql`visit_number >= 1`),
    check(
      "questionnaire_instances_static_bank_range",
      sql`source_type <> 'STATIC_BANK' OR visit_number BETWEEN 1 AND 9`,
    ),
    check(
      "questionnaire_instances_snapshot_is_array",
      sql`jsonb_typeof(questions_snapshot) = 'array'`,
    ),
    check(
      "questionnaire_instances_submitted_consistency",
      sql`status <> 'SUBMITTED' OR submitted_at IS NOT NULL`,
    ),
  ],
).enableRLS();

/** Append-only MR answers. The sole structured source for Phase 2 AI questions and pitches. */
export const questionnaireResponseItems = pgTable(
  "questionnaire_response_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    instanceId: uuid("instance_id")
      .notNull()
      .references(() => questionnaireInstances.id, { onDelete: "cascade" }),
    questionBankId: uuid("question_bank_id").references(() => questionBank.id, {
      onDelete: "set null",
    }),
    snapshotQuestionKey: text("snapshot_question_key").notNull(),
    selectedValue: jsonb("selected_value").notNull().default(sql`'[]'::jsonb`),
    valueText: text("value_text"),
    answeredAt: timestamptz("answered_at").notNull(),
  },
  (t) => [
    unique("questionnaire_response_items_instance_key").on(t.instanceId, t.snapshotQuestionKey),
    check(
      "questionnaire_response_items_selected_is_array",
      sql`jsonb_typeof(selected_value) = 'array'`,
    ),
  ],
).enableRLS();

/* ========================================================================== */
/* 6. Telemetry, Alerts & Joint Visits                                        */
/* ========================================================================== */

/** Unpartitioned by design (TRD §4.1): global client_uuid idempotency + one is_latest row per MR. */
export const locationPings = pgTable(
  "location_pings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientUuid: uuid("client_uuid").notNull().unique(),
    mrUserId: uuid("mr_user_id")
      .notNull()
      .references(() => users.id),
    routePlanId: uuid("route_plan_id").references(() => routePlans.id, { onDelete: "set null" }),
    pingKind: pingKindEnum("ping_kind").notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    accuracyMeters: real("accuracy_meters").notNull(),
    batteryPercent: smallint("battery_percent"),
    networkStatus: text("network_status"),
    platform: devicePlatformEnum("platform").notNull(),
    occurredAt: timestamptz("occurred_at").notNull(),
    recordedAt: timestamptz("recorded_at").notNull().defaultNow(),
    syncLagSeconds: integer("sync_lag_seconds"),
    isLatest: boolean("is_latest").notNull().default(false),
  },
  (t) => [
    uniqueIndex("location_pings_latest_per_mr").on(t.mrUserId).where(sql`is_latest = true`),
    index("location_pings_mr_trail_idx").on(t.mrUserId, t.occurredAt.asc()),
    check("location_pings_latitude_range", sql`latitude BETWEEN -90 AND 90`),
    check("location_pings_longitude_range", sql`longitude BETWEEN -180 AND 180`),
    check("location_pings_accuracy_non_negative", sql`accuracy_meters >= 0`),
    check(
      "location_pings_battery_range",
      sql`battery_percent IS NULL OR battery_percent BETWEEN 0 AND 100`,
    ),
  ],
).enableRLS();

/** Append-only Red / Yellow / DLP alerts raised on-device and ingested via sync batch. */
export const fieldAlerts = pgTable(
  "field_alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientUuid: uuid("client_uuid").notNull().unique(),
    alertType: fieldAlertTypeEnum("alert_type").notNull(),
    subjectUserId: uuid("subject_user_id")
      .notNull()
      .references(() => users.id),
    routePlanStopId: uuid("route_plan_stop_id").references(() => routePlanStops.id, {
      onDelete: "cascade",
    }),
    routeStopTargetId: uuid("route_stop_target_id").references(() => routeStopTargets.id, {
      onDelete: "cascade",
    }),
    doctorId: uuid("doctor_id").references(() => doctors.id, { onDelete: "set null" }),
    chemistId: uuid("chemist_id").references(() => chemists.id, { onDelete: "set null" }),
    distanceMeters: real("distance_meters"),
    details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
    occurredAt: timestamptz("occurred_at").notNull(),
    recordedAt: timestamptz("recorded_at").notNull().defaultNow(),
  },
  (t) => [
    index("field_alerts_subject_occurred_idx").on(t.subjectUserId, t.occurredAt.desc()),
    index("field_alerts_type_occurred_idx").on(t.alertType, t.occurredAt.desc()),
    // Keyset listing across a subtree: ORDER BY occurred_at DESC, id DESC (migration 0011).
    index("field_alerts_occurred_id_idx").on(t.occurredAt.desc(), t.id.desc()),
    index("field_alerts_route_stop_target_idx").on(t.routeStopTargetId),
    check(
      "field_alerts_visit_alert_has_target",
      sql`alert_type = 'DLP_INCIDENT' OR route_stop_target_id IS NOT NULL`,
    ),
  ],
).enableRLS();

/**
 * Joint-visit bell card. Visible to the owning ASM and the subtree RBM / Senior Manager only;
 * the CEO, the MR, and AI pipelines never read this table.
 */
export const jointVisitCards = pgTable(
  "joint_visit_cards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    routePlanId: uuid("route_plan_id")
      .notNull()
      .references(() => routePlans.id, { onDelete: "cascade" }),
    routePlanStopId: uuid("route_plan_stop_id")
      .notNull()
      .references(() => routePlanStops.id, { onDelete: "cascade" }),
    mrUserId: uuid("mr_user_id")
      .notNull()
      .references(() => users.id),
    asmUserId: uuid("asm_user_id")
      .notNull()
      .references(() => users.id),
    targetType: targetTypeEnum("target_type").notNull(),
    // Doctor card: the pin-owning doctor (Main Gate anchor). Chemist card: that chemist.
    doctorId: uuid("doctor_id").references(() => doctors.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id").references(() => chemists.id, { onDelete: "cascade" }),
    pinLatitude: doublePrecision("pin_latitude").notNull(),
    pinLongitude: doublePrecision("pin_longitude").notNull(),
    windowStartedAt: timestamptz("window_started_at").notNull(),
    windowExpiresAt: timestamptz("window_expires_at").notNull(),
    status: jointVisitStatusEnum("status").notNull().default("PENDING"),
    answerClientUuid: uuid("answer_client_uuid").unique(),
    asmLatitude: doublePrecision("asm_latitude"),
    asmLongitude: doublePrecision("asm_longitude"),
    asmAccuracyMeters: real("asm_accuracy_meters"),
    asmDistanceMeters: real("asm_distance_meters"),
    asmCapturedAt: timestamptz("asm_captured_at"),
    coachingNote: text("coaching_note"),
    answeredAt: timestamptz("answered_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("joint_visit_cards_stop_pin_key")
      .on(t.routePlanStopId, t.doctorId, t.chemistId)
      .nullsNotDistinct(),
    index("joint_visit_cards_asm_status_idx").on(t.asmUserId, t.status),
    index("joint_visit_cards_mr_idx").on(t.mrUserId, t.createdAt),
    // Keyset listing of the ASM's bell: ORDER BY created_at DESC, id DESC (migration 0011).
    index("joint_visit_cards_asm_created_idx").on(t.asmUserId, t.createdAt.desc(), t.id.desc()),
    exactlyOneTarget("joint_visit_cards"),
    check("joint_visit_cards_window_order", sql`window_expires_at > window_started_at`),
    // Migration 0011: an expired card is never answered; a stamp always carries a real coaching note.
    check(
      "joint_visit_cards_expired_is_unanswered",
      sql`status <> 'EXPIRED' OR (answered_at IS NULL AND coaching_note IS NULL AND asm_captured_at IS NULL AND answer_client_uuid IS NULL)`,
    ),
    check(
      "joint_visit_cards_stamp_note_not_blank",
      sql`status <> 'JOINT_VISIT' OR length(btrim(coaching_note)) > 0`,
    ),
    check(
      "joint_visit_cards_pending_is_unanswered",
      sql`status <> 'PENDING' OR (answered_at IS NULL AND coaching_note IS NULL AND asm_captured_at IS NULL)`,
    ),
    check("joint_visit_cards_no_is_answered", sql`status <> 'NO' OR answered_at IS NOT NULL`),
    check(
      "joint_visit_cards_stamp_is_complete",
      sql`status <> 'JOINT_VISIT' OR (
        answered_at IS NOT NULL AND coaching_note IS NOT NULL AND asm_captured_at IS NOT NULL
        AND asm_latitude IS NOT NULL AND asm_longitude IS NOT NULL
        AND asm_accuracy_meters IS NOT NULL AND asm_distance_meters IS NOT NULL
        AND asm_captured_at >= window_started_at AND asm_captured_at <= window_expires_at
      )`,
    ),
  ],
).enableRLS();

/** Runtime-tunable thresholds (geofence radii, dwell, watermark expiry, stale timers). */
export const systemSettings = pgTable(
  "system_settings",
  {
    key: text("key").primaryKey(),
    value: jsonb("value").notNull(),
    description: text("description").notNull(),
    updatedBy: uuid("updated_by").references(() => users.id),
    updatedAt: updatedAt(),
  },
  () => [check("system_settings_key_format", sql`key ~ '^[a-z][a-z0-9_.]*$'`)],
).enableRLS();

/* ========================================================================== */
/* 7. Audit, Push & Phase 2 Readiness                                         */
/* ========================================================================== */

/**
 * Monthly RANGE-partitioned on created_at (drizzle-kit cannot express PARTITION BY; the clause is
 * appended in drizzle/0000_initial_schema.sql and partitions are managed in migration 0001).
 */
export const piiAccessAudit = pgTable(
  "pii_access_audit",
  {
    id: uuid("id").notNull().defaultRandom(),
    createdAt: createdAt(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id),
    actorRole: userRoleEnum("actor_role").notNull(),
    action: piiAccessActionEnum("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: uuid("resource_id"),
    rowCount: integer("row_count"),
    requestFilters: jsonb("request_filters").notNull().default(sql`'{}'::jsonb`),
    requestId: text("request_id"),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.createdAt] }),
    index("pii_access_audit_actor_idx").on(t.actorUserId, t.createdAt),
  ],
).enableRLS();

/** Append-only audit of every CEO Text-to-SQL attempt. */
export const execQueryLog = pgTable(
  "exec_query_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    question: text("question").notNull(),
    generatedSql: text("generated_sql"),
    status: execQueryStatusEnum("status").notNull(),
    rejectionReason: text("rejection_reason"),
    rowCount: integer("row_count"),
    durationMs: integer("duration_ms"),
    model: text("model").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("exec_query_log_user_idx").on(t.userId, t.createdAt)],
).enableRLS();

export const notificationLog = pgTable(
  "notification_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recipientUserId: uuid("recipient_user_id")
      .notNull()
      .references(() => users.id),
    channel: notificationChannelEnum("channel").notNull(),
    notificationType: text("notification_type").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    status: notificationStatusEnum("status").notNull().default("QUEUED"),
    expoTicketId: text("expo_ticket_id"),
    errorMessage: text("error_message"),
    attemptCount: smallint("attempt_count").notNull().default(0),
    createdAt: createdAt(),
    sentAt: timestamptz("sent_at"),
    receiptCheckedAt: timestamptz("receipt_checked_at"),
  },
  (t) => [
    index("notification_log_recipient_idx").on(t.recipientUserId, t.createdAt.desc()),
    index("notification_log_pending_receipts_idx")
      .on(t.createdAt)
      .where(sql`status IN ('QUEUED', 'SENT')`),
    check("notification_log_attempts_non_negative", sql`attempt_count >= 0`),
  ],
).enableRLS();

/** Append-only DPDP consent ledger; a withdrawal is a new row with granted = false. */
export const consentRecords = pgTable(
  "consent_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientUuid: uuid("client_uuid").notNull().unique(),
    targetType: targetTypeEnum("target_type").notNull(),
    doctorId: uuid("doctor_id").references(() => doctors.id, { onDelete: "cascade" }),
    chemistId: uuid("chemist_id").references(() => chemists.id, { onDelete: "cascade" }),
    consentType: consentTypeEnum("consent_type").notNull(),
    granted: boolean("granted").notNull(),
    noticeVersion: text("notice_version").notNull(),
    capturedBy: uuid("captured_by")
      .notNull()
      .references(() => users.id),
    occurredAt: timestamptz("occurred_at").notNull(),
    recordedAt: timestamptz("recorded_at").notNull().defaultNow(),
    evidence: jsonb("evidence").notNull().default(sql`'{}'::jsonb`),
  },
  (t) => [
    index("consent_records_doctor_idx").on(t.doctorId, t.consentType, t.occurredAt),
    index("consent_records_chemist_idx").on(t.chemistId, t.consentType, t.occurredAt),
    exactlyOneTarget("consent_records"),
  ],
).enableRLS();

/** Stockist PDFs in private Supabase Storage. `file_hash` is internal and never projected to clients. */
export const stockistUploads = pgTable(
  "stockist_uploads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    uploadedBy: uuid("uploaded_by")
      .notNull()
      .references(() => users.id),
    storageObjectPath: text("storage_object_path").notNull().unique(),
    originalFilename: text("original_filename").notNull(),
    fileSizeBytes: integer("file_size_bytes").notNull(),
    fileHash: text("file_hash").notNull().unique(),
    stockistName: text("stockist_name"),
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    status: stockistUploadStatusEnum("status").notNull().default("UPLOADED"),
    extractionError: text("extraction_error"),
    extractedRowCount: integer("extracted_row_count"),
    createdAt: createdAt(),
    extractedAt: timestamptz("extracted_at"),
    purgedAt: timestamptz("purged_at"),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("stockist_uploads_uploader_idx").on(t.uploadedBy, t.createdAt),
    index("stockist_uploads_purge_idx")
      .on(t.createdAt)
      .where(sql`purged_at IS NULL`),
    check("stockist_uploads_max_10mb", sql`file_size_bytes BETWEEN 1 AND 10485760`),
    check("stockist_uploads_sha256_hex", sql`file_hash ~ '^[0-9a-f]{64}$'`),
    check(
      "stockist_uploads_period_order",
      sql`period_start IS NULL OR period_end IS NULL OR period_end >= period_start`,
    ),
    check("stockist_uploads_purged_consistency", sql`(status = 'PURGED') = (purged_at IS NOT NULL)`),
  ],
).enableRLS();

/** Gemini extracts raw rows only; deterministic Express code performs matching and credit. */
export const stockistSalesLines = pgTable(
  "stockist_sales_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    uploadId: uuid("upload_id")
      .notNull()
      .references(() => stockistUploads.id, { onDelete: "cascade" }),
    lineNumber: integer("line_number").notNull(),
    rawRow: jsonb("raw_row").notNull(),
    rawPartyName: text("raw_party_name"),
    rawProductName: text("raw_product_name"),
    quantity: numeric("quantity", { precision: 14, scale: 3 }),
    amount: numeric("amount", { precision: 14, scale: 2 }),
    matchedDoctorId: uuid("matched_doctor_id").references(() => doctors.id, {
      onDelete: "set null",
    }),
    matchedChemistId: uuid("matched_chemist_id").references(() => chemists.id, {
      onDelete: "set null",
    }),
    matchedMrUserId: uuid("matched_mr_user_id").references(() => users.id),
    matchStatus: salesMatchStatusEnum("match_status").notNull().default("UNMATCHED"),
    matchConfidence: real("match_confidence"),
    approvalStatus: approvalDecisionEnum("approval_status").notNull().default("PENDING"),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamptz("approved_at"),
    escalatedAt: timestamptz("escalated_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("stockist_sales_lines_upload_line_key").on(t.uploadId, t.lineNumber),
    index("stockist_sales_lines_approval_idx").on(t.approvalStatus, t.createdAt),
    index("stockist_sales_lines_matched_mr_idx").on(t.matchedMrUserId),
    check(
      "stockist_sales_lines_single_party_match",
      sql`matched_doctor_id IS NULL OR matched_chemist_id IS NULL`,
    ),
    check(
      "stockist_sales_lines_confidence_range",
      sql`match_confidence IS NULL OR match_confidence BETWEEN 0 AND 1`,
    ),
    check(
      "stockist_sales_lines_approval_consistency",
      sql`(approval_status = 'PENDING') = (approved_by IS NULL AND approved_at IS NULL)`,
    ),
  ],
).enableRLS();
