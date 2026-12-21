import {
  ChemistLinkTierSchema,
  CustomerStatusSchema,
  DoctorCategorySchema,
  DoctorChemistLinkStatusSchema,
  FacilityTypeSchema,
  RoleSchema,
} from "@dravya/shared";
import { z } from "zod";

/**
 * Response contracts for the Directory (Step 4.3): GET /api/doctors, GET /api/chemists, the territory pickers and the
 * two create endpoints. Same policy as ./read-models: tolerant (`z.object`, unknown keys stripped), but every field the
 * app reads is validated. Raw API DTOs are reduced to the flat `Directory*` rows in features/directory/models.
 */

const isoLike = z.string().min(1);

const territorySchema = z.object({
  region: z.object({ id: z.uuid(), code: z.string().nullable(), name: z.string().nullable() }).nullable(),
  area: z.object({ id: z.uuid(), code: z.string().nullable(), name: z.string().nullable() }).nullable(),
  micro_area: z.object({ id: z.uuid(), name: z.string().nullable() }),
});

/**
 * Real SQL counts of completed visits (IST calendar month / all time) and the latest one. Older API builds omit them
 * -> 0 / null ("Never").
 */
const visitCountFields = {
  visits_this_month: z.number().int().nonnegative().default(0),
  total_career_visits: z.number().int().nonnegative().default(0),
  last_visited_at: z.string().nullable().default(null),
};

/** One tiered Doctor <-> Chemist link (drizzle/0014), already sorted PRIMARY -> SECONDARY -> TERRITORY by the API. */
const linkFields = {
  link_id: z.uuid(),
  link_tier: ChemistLinkTierSchema,
  distance_meters: z.number().nonnegative(),
  status: DoctorChemistLinkStatusSchema,
};
const linkedChemistSchema = z.object({ ...linkFields, chemist: z.object({ id: z.uuid(), code: z.string().nullable(), name: z.string() }) });
const linkedDoctorSchema = z.object({ ...linkFields, doctor: z.object({ id: z.uuid(), code: z.string().nullable(), full_name: z.string() }) });
export type LinkedChemistDto = z.output<typeof linkedChemistSchema>;
export type LinkedDoctorDto = z.output<typeof linkedDoctorSchema>;

const optionalText = z.string().nullable().default(null);

/** Who created the row (`created_by` + `submitted_by_role`). Older API builds omit it, so it stays optional. */
const submittedBySchema = z.object({ id: z.uuid(), full_name: z.string(), employee_code: z.string().nullable(), role: RoleSchema });
export type SubmittedByDto = z.output<typeof submittedBySchema>;

const approvalFields = {
  submitted_by: submittedBySchema.nullable().optional(),
  rejection_reason: z.string().nullable().optional(),
};

export const DoctorDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().nullable(),
  full_name: z.string(),
  clinic_name: z.string().nullable(),
  specialty: z.string().nullable(),
  qualification: optionalText,
  gender: optionalText,
  opd_window: optionalText,
  whatsapp_number: optionalText,
  email: optionalText,
  medical_reg_number: optionalText,
  category: DoctorCategorySchema.nullable(),
  facility_type: FacilityTypeSchema,
  /** The pin-owning Main Gate doctor when this doctor joined an existing hospital. */
  shared_facility_id: z.uuid().nullable().default(null),
  is_dispensing: z.boolean().default(false),
  address: z.string().nullable(),
  phone: z.string().nullable().default(null),
  latitude: z.number(),
  longitude: z.number(),
  pin_accuracy_meters: z.number(),
  /** entity_status: PENDING_APPROVAL, ACTIVE, REJECTED, PIN_REDROP_REQUIRED, INACTIVE (left open on purpose). */
  status: z.string(),
  ...approvalFields,
  total_visit_count: z.number().int().nonnegative(),
  ...visitCountFields,
  linked_chemists: z.array(linkedChemistSchema).default([]),
  pending_link_requests: z.array(z.object({ id: z.uuid(), chemist: z.object({ id: z.uuid(), name: z.string() }) })).default([]),
  territory: territorySchema,
  /** Set when the row came from an offline-capable submission (matches the local outbox row). */
  client_uuid: z.uuid().nullable().default(null),
  created_at: isoLike,
});
export type DoctorDto = z.output<typeof DoctorDtoSchema>;

export const ChemistDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().nullable(),
  name: z.string(),
  owner_name: z.string().nullable(),
  drug_license_number: optionalText,
  whatsapp_number: optionalText,
  email: optionalText,
  address: z.string().nullable(),
  phone: z.string().nullable().default(null),
  linked_doctor: z.object({ id: z.uuid(), code: z.string().nullable(), full_name: z.string().nullable() }).nullable(),
  linked_doctors: z.array(linkedDoctorSchema).default([]),
  latitude: z.number(),
  longitude: z.number(),
  pin_accuracy_meters: z.number(),
  status: z.string(),
  ...approvalFields,
  total_visit_count: z.number().int().nonnegative(),
  ...visitCountFields,
  pending_link_requests: z.array(z.object({ id: z.uuid(), doctor: z.object({ id: z.uuid(), name: z.string() }) })).default([]),
  customer_status: CustomerStatusSchema,
  territory: territorySchema,
  client_uuid: z.uuid().nullable().default(null),
  created_at: isoLike,
});
export type ChemistDto = z.output<typeof ChemistDtoSchema>;

export const DoctorPageSchema = z.object({ items: z.array(DoctorDtoSchema), next_cursor: z.string().nullable() });
export const ChemistPageSchema = z.object({ items: z.array(ChemistDtoSchema), next_cursor: z.string().nullable() });
export const CreatedDoctorResponseSchema = z.object({ doctor: DoctorDtoSchema });
export const CreatedChemistResponseSchema = z.object({ chemist: ChemistDtoSchema });
export const CreatedLinkRequestResponseSchema = z.object({ link_request: z.object({ id: z.uuid(), status: z.string() }) });

/** GET /api/doctors/main-gates: ACTIVE Main Gate hospitals of one Micro-Area ("Join Existing Hospital"). */
export const MainGatePageSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      code: z.string().nullable(),
      clinic_name: z.string().nullable(),
      gate_doctor_name: z.string(),
      address: z.string().nullable(),
      latitude: z.number(),
      longitude: z.number(),
      doctor_count: z.number().int().min(1),
    }),
  ),
  next_cursor: z.string().nullable(),
});
export type MainGateDto = z.output<typeof MainGatePageSchema>["items"][number];

/* -------------------------------------------------------------------------- */
/* Territory pickers                                                          */
/* -------------------------------------------------------------------------- */

export const StateListResponseSchema = z.object({
  items: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string() })),
});
export type StateOption = z.output<typeof StateListResponseSchema>["items"][number];

export const CityListResponseSchema = z.object({
  items: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string(), state_id: z.uuid() })),
  next_cursor: z.string().nullable(),
});
export type CityOption = z.output<typeof CityListResponseSchema>["items"][number];

export const MicroAreaListResponseSchema = z.object({
  items: z.array(z.object({ id: z.uuid(), area_id: z.uuid(), name: z.string() })),
  next_cursor: z.string().nullable(),
});
export type MicroAreaOption = z.output<typeof MicroAreaListResponseSchema>["items"][number];
