import { z } from "zod";
import { CursorPaginationQuerySchema } from "./pagination.ts";

/**
 * 5-section entity profiles, live GPS pins and tiered Doctor <-> Chemist links (drizzle/0014).
 *
 *   - A pin is saved only from a live fix of <= 20 m (the GPS anchor) and IS that fix: the pin may not be moved
 *     away from it (<= 0.5 m floating-point tolerance). There is no manual pin dragging.
 *   - Every link tier (PRIMARY, SECONDARY, TERRITORY) is <= 200 m between the doctor's and the chemist's pin.
 *   - A doctor holds at most one ACTIVE PRIMARY chemist; a chemist may serve many doctors.
 *   - A dispensing doctor dispenses from the clinic: zero linked chemists (Shelf Stock Check applies to them).
 *
 * Master Guide geofences are NOT defined here and stay untouched: arrival 120 m (Android) / 200 m (iPhone),
 * doorstep 50 m for 60 s, watermark expiry 100 m (Front Door, chemist) / 250 m (Main Gate), ASM joint visit 250 m.
 */

export const MAX_PIN_SAVE_ACCURACY_METERS = 20;
/** Floating-point tolerance between the saved pin and its live GPS anchor; anything further is a moved pin. */
export const MAX_PIN_ANCHOR_OFFSET_METERS = 0.5;
export const NEARBY_DUPLICATE_WARNING_METERS = 100;
/** Applies to all three tiers. */
export const MAX_CHEMIST_LINK_DISTANCE_METERS = 200;

export const DOCTOR_GENDERS = ["MALE", "FEMALE", "OTHER", "PREFER_NOT_TO_SAY"] as const;
export const DoctorGenderSchema = z.enum(DOCTOR_GENDERS);
export type DoctorGender = z.infer<typeof DoctorGenderSchema>;

export const DOCTOR_QUALIFICATIONS = [
  "MBBS", "MD", "MS", "DNB", "DM", "MCh", "BDS", "MDS", "BAMS", "BHMS", "BUMS", "OTHER",
] as const;
export const DoctorQualificationSchema = z.enum(DOCTOR_QUALIFICATIONS);
export type DoctorQualification = z.infer<typeof DoctorQualificationSchema>;

/** Select-only Doctor Specialty (Add Doctor Section 1): new values must be one of these, never free text. */
export const SPECIALTIES = [
  "General Physician",
  "Cardiologist",
  "Pediatrician",
  "Gynecologist",
  "Orthopedic Surgeon",
  "Dermatologist",
  "ENT Specialist",
  "Neurologist",
  "Psychiatrist",
  "Pulmonologist",
  "Gastroenterologist",
  "Nephrologist",
  "Urologist",
  "Endocrinologist",
  "Diabetologist",
  "Oncologist",
  "Ophthalmologist",
  "Rheumatologist",
  "General Surgeon",
  "Dentist",
  "Ayurveda Practitioner",
  "Homeopath",
] as const;
export const SpecialtySchema = z.enum(SPECIALTIES);
export type Specialty = z.infer<typeof SpecialtySchema>;

export const isSpecialty = (value: string): value is Specialty => (SPECIALTIES as readonly string[]).includes(value);

export const OPD_WINDOWS = ["MORNING", "EVENING", "BOTH"] as const;
export const OpdWindowSchema = z.enum(OPD_WINDOWS);
export type OpdWindow = z.infer<typeof OpdWindowSchema>;

/** Display and sort order: PRIMARY first. */
export const CHEMIST_LINK_TIERS = ["PRIMARY", "SECONDARY", "TERRITORY"] as const;
export const ChemistLinkTierSchema = z.enum(CHEMIST_LINK_TIERS);
export type ChemistLinkTier = z.infer<typeof ChemistLinkTierSchema>;

export const DOCTOR_CHEMIST_LINK_STATUSES = ["PENDING_APPROVAL", "ACTIVE", "REJECTED"] as const;
export const DoctorChemistLinkStatusSchema = z.enum(DOCTOR_CHEMIST_LINK_STATUSES);
export type DoctorChemistLinkStatus = z.infer<typeof DoctorChemistLinkStatusSchema>;

export const linkTierRank = (tier: ChemistLinkTier): number => CHEMIST_LINK_TIERS.indexOf(tier);

/** Upper bound on links filed together with one new entity (a pharmacy cluster, not a whole Micro-Area). */
export const MAX_INITIAL_LINKS = 20;

/* -------------------------------------------------------------------------- */
/* Geometry (same mean Earth radius as the API and the 0011 / 0014 triggers)    */
/* -------------------------------------------------------------------------- */

const EARTH_RADIUS_METERS = 6_371_008.8;
const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

export type GeoPoint = { latitude: number; longitude: number };

export function geoDistanceMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(a.latitude)) * Math.cos(toRadians(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** True when `pin` is the live GPS `anchor` itself (within the floating-point tolerance), i.e. it was never moved. */
export const isPinOnAnchor = (anchor: GeoPoint, pin: GeoPoint): boolean => geoDistanceMeters(anchor, pin) <= MAX_PIN_ANCHOR_OFFSET_METERS;

/* -------------------------------------------------------------------------- */
/* Request pieces                                                             */
/* -------------------------------------------------------------------------- */

export const LinkedChemistInputSchema = z.strictObject({ chemist_id: z.uuid(), link_tier: ChemistLinkTierSchema });
export type LinkedChemistInput = z.output<typeof LinkedChemistInputSchema>;

export const LinkedDoctorInputSchema = z.strictObject({ doctor_id: z.uuid(), link_tier: ChemistLinkTierSchema });
export type LinkedDoctorInput = z.output<typeof LinkedDoctorInputSchema>;

/* -------------------------------------------------------------------------- */
/* Response DTOs                                                              */
/* -------------------------------------------------------------------------- */

const linkFields = {
  link_id: z.uuid(),
  link_tier: ChemistLinkTierSchema,
  distance_meters: z.number().min(0).max(MAX_CHEMIST_LINK_DISTANCE_METERS),
  status: DoctorChemistLinkStatusSchema,
};

/** One entry of `doctor.linked_chemists`, sorted PRIMARY -> SECONDARY -> TERRITORY. */
export const LinkedChemistSchema = z.strictObject({
  ...linkFields,
  chemist: z.strictObject({ id: z.uuid(), code: z.string().nullable(), name: z.string() }),
});
export type LinkedChemist = z.output<typeof LinkedChemistSchema>;

/** One entry of `chemist.linked_doctors`, sorted PRIMARY -> SECONDARY -> TERRITORY. */
export const LinkedDoctorSchema = z.strictObject({
  ...linkFields,
  doctor: z.strictObject({ id: z.uuid(), code: z.string().nullable(), full_name: z.string() }),
});
export type LinkedDoctor = z.output<typeof LinkedDoctorSchema>;

/** GET /api/doctors/main-gates: ACTIVE Main Gate hospitals of a Micro-Area for "Join Existing Hospital". */
export const ListMainGatesQuerySchema = CursorPaginationQuerySchema.extend({
  microAreaId: z.uuid(),
  cursor: z.uuid().optional(),
});
export type ListMainGatesQuery = z.output<typeof ListMainGatesQuerySchema>;

export const MainGateFacilitySchema = z.strictObject({
  id: z.uuid(),
  code: z.string().nullable(),
  clinic_name: z.string().nullable(),
  gate_doctor_name: z.string(),
  address: z.string().nullable(),
  latitude: z.number(),
  longitude: z.number(),
  doctor_count: z.number().int().min(1),
});
export type MainGateFacility = z.output<typeof MainGateFacilitySchema>;

export const MainGateListResponseSchema = z.strictObject({
  items: z.array(MainGateFacilitySchema),
  next_cursor: z.string().nullable(),
});
export type MainGateListResponse = z.output<typeof MainGateListResponseSchema>;
