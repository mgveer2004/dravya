import { z } from "zod";
import { DoctorCategorySchema, EntityStatusSchema, FacilityTypeSchema } from "./enums.ts";
import { CursorPaginationQuerySchema } from "./pagination.ts";

/**
 * Doctors, chemists, and the two-level approval queue (Step 3B, drizzle/0009).
 *
 * Lifecycle:  PENDING_APPROVAL ──approve──▶ ACTIVE ◀──▶ INACTIVE
 *                   │  ▲                       (permanent code stamped on first approval)
 *                   │  └─ resubmit-pin (MR) ── PIN_REDROP_REQUIRED ◀─ request-pin-redrop (ASM)
 *                   └──reject──▶ REJECTED (code stays NULL)
 *
 * MR submissions are approved by their ASM; ASM submissions by their RBM. Every object is strict:
 * unknown keys (role, status, code, approved_by, total_visit_count, identity_group_id, …) → 400.
 */

/** Rough bounding box of India, used to catch swapped / zeroed coordinates early. */
export const INDIA_LATITUDE_RANGE = { min: 6, max: 38 } as const;
export const INDIA_LONGITUDE_RANGE = { min: 68, max: 98 } as const;

export const latitudeSchema = z.number().min(INDIA_LATITUDE_RANGE.min).max(INDIA_LATITUDE_RANGE.max);
export const longitudeSchema = z.number().min(INDIA_LONGITUDE_RANGE.min).max(INDIA_LONGITUDE_RANGE.max);

export const ENTITY_TYPES = ["doctor", "chemist"] as const;
export const EntityTypeSchema = z.enum(ENTITY_TYPES);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const DOCTOR_MATCH_CRITERIA = ["NAME_REG_DOB", "NAME_REG", "NAME_DOB"] as const;
export const DoctorMatchCriteriaSchema = z.enum(DOCTOR_MATCH_CRITERIA);
export type DoctorMatchCriteria = z.infer<typeof DoctorMatchCriteriaSchema>;

export const DOCTOR_MATCH_STATUSES = ["PENDING", "CONFIRMED_SAME", "NOT_SAME"] as const;
export const DoctorMatchStatusSchema = z.enum(DOCTOR_MATCH_STATUSES);
export type DoctorMatchStatus = z.infer<typeof DoctorMatchStatusSchema>;

/** Statuses the approval queue can hold. */
export const APPROVAL_QUEUE_STATUSES = ["PENDING_APPROVAL", "PIN_REDROP_REQUIRED"] as const;
export const ApprovalQueueStatusSchema = z.enum(APPROVAL_QUEUE_STATUSES);

/* -------------------------------------------------------------------------- */
/* Field schemas                                                              */
/* -------------------------------------------------------------------------- */

const hasLetterOrDigit = (value: string) => /[\p{L}\p{N}]/u.test(value);

const entityNameSchema = z
  .string()
  .trim()
  .min(2)
  .max(120)
  .refine(hasLetterOrDigit, { message: "Must contain letters or digits" });
const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 -]{5,17}[0-9]$/, "Invalid phone number");
const emailSchema = z.email().max(254);
const shortTextSchema = (max: number) => z.string().trim().min(1).max(max);

const medicalRegNumberSchema = z
  .string()
  .trim()
  .min(3)
  .max(40)
  .refine(hasLetterOrDigit, { message: "Must contain letters or digits" });

/** Upper-cased and trimmed on the way in, so storage and the unique index see one canonical form. */
const drugLicenseSchema = z
  .string()
  .trim()
  .min(3)
  .max(40)
  .transform((value) => value.toUpperCase());

const dateOfBirthSchema = z.iso.date().refine((value) => value >= "1900-01-01" && value <= new Date().toISOString().slice(0, 10), {
  message: "Must be a past date",
});

const pinFields = {
  latitude: latitudeSchema,
  longitude: longitudeSchema,
  pin_accuracy_meters: z.number().min(0).max(5000),
  pin_captured_at: z.iso.datetime({ offset: true }).optional(),
};

const nonEmpty = <T extends Record<string, unknown>>(value: T) => Object.values(value).some((v) => v !== undefined);
const NON_EMPTY_MESSAGE = { message: "Provide at least one field to change" };

/* -------------------------------------------------------------------------- */
/* Doctors                                                                    */
/* -------------------------------------------------------------------------- */

/** POST /api/doctors (MR, ASM). Always starts PENDING_APPROVAL with code NULL. */
export const CreateDoctorRequestSchema = z.strictObject({
  micro_area_id: z.uuid(),
  full_name: entityNameSchema,
  facility_type: FacilityTypeSchema,
  clinic_name: shortTextSchema(160).optional(),
  specialty: shortTextSchema(120).optional(),
  qualification: shortTextSchema(160).optional(),
  category: DoctorCategorySchema.optional(),
  phone: phoneSchema.optional(),
  email: emailSchema.optional(),
  timings: shortTextSchema(200).optional(),
  address: shortTextSchema(300).optional(),
  date_of_birth: dateOfBirthSchema.optional(),
  medical_reg_number: medicalRegNumberSchema.optional(),
  ...pinFields,
});
export type CreateDoctorRequest = z.output<typeof CreateDoctorRequestSchema>;

/** PATCH while PENDING_APPROVAL (the ASM fixes typos; the pin is never editable here). */
export const UpdatePendingDoctorRequestSchema = z
  .strictObject({
    full_name: entityNameSchema.optional(),
    clinic_name: shortTextSchema(160).optional(),
    specialty: shortTextSchema(120).optional(),
    qualification: shortTextSchema(160).optional(),
    phone: phoneSchema.optional(),
    email: emailSchema.optional(),
    timings: shortTextSchema(200).optional(),
    date_of_birth: dateOfBirthSchema.optional(),
    medical_reg_number: medicalRegNumberSchema.optional(),
  })
  .refine(nonEmpty, NON_EMPTY_MESSAGE);
export type UpdatePendingDoctorRequest = z.output<typeof UpdatePendingDoctorRequestSchema>;

/** PATCH once ACTIVE / INACTIVE: name, pin, code, and visit count are locked (unknown key → 400). */
export const UpdateActiveDoctorRequestSchema = z
  .strictObject({
    clinic_name: shortTextSchema(160).optional(),
    specialty: shortTextSchema(120).optional(),
    qualification: shortTextSchema(160).optional(),
    phone: phoneSchema.optional(),
    email: emailSchema.optional(),
    timings: shortTextSchema(200).optional(),
    date_of_birth: dateOfBirthSchema.optional(),
    medical_reg_number: medicalRegNumberSchema.optional(),
  })
  .refine(nonEmpty, NON_EMPTY_MESSAGE);
export type UpdateActiveDoctorRequest = z.output<typeof UpdateActiveDoctorRequestSchema>;

/* -------------------------------------------------------------------------- */
/* Chemists                                                                   */
/* -------------------------------------------------------------------------- */

/** POST /api/chemists (MR, ASM). `linked_doctor_id: null` (or omitted) = independent chemist. */
export const CreateChemistRequestSchema = z.strictObject({
  micro_area_id: z.uuid(),
  name: entityNameSchema,
  owner_name: shortTextSchema(120).optional(),
  linked_doctor_id: z.uuid().nullable().optional(),
  phone: phoneSchema.optional(),
  email: emailSchema.optional(),
  timings: shortTextSchema(200).optional(),
  address: shortTextSchema(300).optional(),
  drug_license_number: drugLicenseSchema.optional(),
  ...pinFields,
});
export type CreateChemistRequest = z.output<typeof CreateChemistRequestSchema>;

export const UpdatePendingChemistRequestSchema = z
  .strictObject({
    name: entityNameSchema.optional(),
    owner_name: shortTextSchema(120).optional(),
    linked_doctor_id: z.uuid().nullable().optional(),
    phone: phoneSchema.optional(),
    email: emailSchema.optional(),
    timings: shortTextSchema(200).optional(),
    address: shortTextSchema(300).optional(),
    drug_license_number: drugLicenseSchema.optional(),
  })
  .refine(nonEmpty, NON_EMPTY_MESSAGE);
export type UpdatePendingChemistRequest = z.output<typeof UpdatePendingChemistRequestSchema>;

export const UpdateActiveChemistRequestSchema = z
  .strictObject({
    owner_name: shortTextSchema(120).optional(),
    linked_doctor_id: z.uuid().nullable().optional(),
    phone: phoneSchema.optional(),
    email: emailSchema.optional(),
    timings: shortTextSchema(200).optional(),
    address: shortTextSchema(300).optional(),
    drug_license_number: drugLicenseSchema.optional(),
  })
  .refine(nonEmpty, NON_EMPTY_MESSAGE);
export type UpdateActiveChemistRequest = z.output<typeof UpdateActiveChemistRequestSchema>;

/* -------------------------------------------------------------------------- */
/* Pin re-drop, status toggle, approval actions                               */
/* -------------------------------------------------------------------------- */

/** POST /:id/resubmit-pin (MR, own PIN_REDROP_REQUIRED submission only). */
export const ResubmitPinRequestSchema = z.strictObject(pinFields);
export type ResubmitPinRequest = z.output<typeof ResubmitPinRequestSchema>;

/** PATCH /:id/status (ASM, CEO): deactivate or reactivate; rows are never deleted. */
export const ChangeEntityStatusRequestSchema = z
  .strictObject({
    status: z.enum(["ACTIVE", "INACTIVE"]),
    reason: z.string().trim().min(3).max(500).optional(),
  })
  .refine((value) => value.status === "ACTIVE" || value.reason !== undefined, {
    message: "A reason is required to deactivate",
    path: ["reason"],
  });
export type ChangeEntityStatusRequest = z.output<typeof ChangeEntityStatusRequestSchema>;

export const ApprovalActionParamsSchema = z.strictObject({ entityType: EntityTypeSchema, id: z.uuid() });
export type ApprovalActionParams = z.output<typeof ApprovalActionParamsSchema>;

export const ApproveEntityRequestSchema = z.strictObject({ note: z.string().trim().min(1).max(500).optional() });
export type ApproveEntityRequest = z.output<typeof ApproveEntityRequestSchema>;

export const RequestPinRedropRequestSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export type RequestPinRedropRequest = z.output<typeof RequestPinRedropRequestSchema>;

export const RejectEntityRequestSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export type RejectEntityRequest = z.output<typeof RejectEntityRequestSchema>;

/** POST /api/doctor-matches/:id/decide (RBM only). */
export const DecideDoctorMatchRequestSchema = z.strictObject({
  decision: z.enum(["CONFIRMED_SAME", "NOT_SAME"]),
});
export type DecideDoctorMatchRequest = z.output<typeof DecideDoctorMatchRequestSchema>;

/* -------------------------------------------------------------------------- */
/* Queries                                                                    */
/* -------------------------------------------------------------------------- */

const entityCursorQuery = CursorPaginationQuerySchema.extend({ cursor: z.uuid().optional() });

const entityListFilters = {
  areaId: z.uuid().optional(),
  microAreaId: z.uuid().optional(),
  status: EntityStatusSchema.optional(),
  /** Name or permanent code. `search` (inherited) is accepted as an alias. */
  q: z.string().trim().min(1).max(100).optional(),
};

export const ListDoctorsQuerySchema = entityCursorQuery.extend({
  ...entityListFilters,
  facilityType: FacilityTypeSchema.optional(),
});
export type ListDoctorsQuery = z.output<typeof ListDoctorsQuerySchema>;

export const ListChemistsQuerySchema = entityCursorQuery.extend(entityListFilters);
export type ListChemistsQuery = z.output<typeof ListChemistsQuerySchema>;

export const ListApprovalsQuerySchema = entityCursorQuery.extend({
  entityType: EntityTypeSchema.optional(),
  status: ApprovalQueueStatusSchema.optional(),
});
export type ListApprovalsQuery = z.output<typeof ListApprovalsQuerySchema>;

export const ListDoctorMatchesQuerySchema = entityCursorQuery.extend({
  status: DoctorMatchStatusSchema.optional(),
});
export type ListDoctorMatchesQuery = z.output<typeof ListDoctorMatchesQuerySchema>;
