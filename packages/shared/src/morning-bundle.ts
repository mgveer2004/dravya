import { z } from "zod";
import { FormTimestampSchema } from "./execution-common.ts";
import { productClinicalCamelFields } from "./product-catalog.ts";

/**
 * Read-only metadata the morning prefetch bundle carries so the Step 4.5 forms work fully offline.
 * (The bundle itself is assembled server-side in a later pass; these are the shapes it will embed.)
 */

export const PRODUCT_DEFAULT_COMPETITORS_MAX = 20;

/**
 * A catalog product. `defaultCompetitors` seed the V3_Q1 and chemist "top competitor brand" presets.
 * Clinical fields are optional so visit-form fixtures written before 0023 still parse. The morning bundle
 * sends them for every active brand. `imageUrl` is display-only.
 */
export const ProductCatalogItemSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1).max(200),
  category: z.string().min(1).max(120),
  defaultCompetitors: z.array(z.string().trim().min(1).max(120)).max(PRODUCT_DEFAULT_COMPETITORS_MAX),
  ...productClinicalCamelFields,
});
export type ProductCatalogItem = z.output<typeof ProductCatalogItemSchema>;

/** An active chemist Launch Survey for the MR's areas; `completedChemistIds` hides chemists already surveyed. */
export const LaunchSurveySummarySchema = z.strictObject({
  id: z.uuid(),
  title: z.string().min(1).max(200),
  productName: z.string().min(1).max(200),
  categoryName: z.string().min(1).max(120),
  areaIds: z.array(z.uuid()),
  startsAt: FormTimestampSchema,
  endsAt: FormTimestampSchema,
  completedChemistIds: z.array(z.uuid()),
});
export type LaunchSurveySummary = z.output<typeof LaunchSurveySummarySchema>;

/**
 * Extra per-doctor fields for the morning bundle.
 * - `completedVisitStage`: the highest profiling stage already completed (0 = none yet; the next form is
 *   `completedVisitStage + 1`, capped at 10 for post-handover visits).
 * - `isDispensingDoctor`: shows the clinic stock and Point of Business section.
 * - `hasWhatsappNumber`: lets the app nudge when "WhatsApp" is chosen but no number is on file.
 */
export const DoctorBundleMetadataSchema = z.strictObject({
  completedVisitStage: z.number().int().min(0).max(10),
  isDispensingDoctor: z.boolean(),
  hasWhatsappNumber: z.boolean(),
});
export type DoctorBundleMetadata = z.output<typeof DoctorBundleMetadataSchema>;
