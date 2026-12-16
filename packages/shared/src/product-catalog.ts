import { z } from "zod";

/**
 * Clinical catalog fields added in migration 0023.
 * Every field is optional so older cached payloads and test fixtures still parse.
 * Active catalog responses always send them: null / [] when the row has no copy yet.
 * `imageUrl` is a small pack photo filled later from the admin portal. Mobile only displays it.
 */

export const ProductSpecialtyPitchSchema = z.strictObject({
  specialty: z.string(),
  title: z.string(),
  points: z.array(z.string()),
});
export type ProductSpecialtyPitch = z.output<typeof ProductSpecialtyPitchSchema>;

export const productClinicalSnakeFields = {
  product_code: z.string().nullable().optional(),
  dosage_form: z.string().nullable().optional(),
  therapy_area: z.string().nullable().optional(),
  secondary_therapy_areas: z.array(z.string()).optional(),
  composition: z.string().nullable().optional(),
  tagline: z.string().nullable().optional(),
  highlights: z.array(z.string()).optional(),
  indications: z.array(z.string()).optional(),
  specialty_pitches: z.array(ProductSpecialtyPitchSchema).optional(),
  usage_directions: z.string().nullable().optional(),
  image_url: z.string().nullable().optional(),
  display_order: z.number().int().nonnegative().optional(),
};

export const productClinicalCamelFields = {
  productCode: z.string().nullable().optional(),
  dosageForm: z.string().nullable().optional(),
  therapyArea: z.string().nullable().optional(),
  secondaryTherapyAreas: z.array(z.string()).optional(),
  composition: z.string().nullable().optional(),
  tagline: z.string().nullable().optional(),
  highlights: z.array(z.string()).optional(),
  indications: z.array(z.string()).optional(),
  specialtyPitches: z.array(ProductSpecialtyPitchSchema).optional(),
  usageDirections: z.string().nullable().optional(),
  imageUrl: z.string().nullable().optional(),
  displayOrder: z.number().int().nonnegative().optional(),
};
