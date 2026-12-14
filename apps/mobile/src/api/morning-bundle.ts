import {
  DoctorBundleMetadataSchema,
  LaunchSurveySummarySchema,
  ProductCatalogItemSchema,
  type DoctorBundleMetadata,
  type LaunchSurveySummary,
  type ProductCatalogItem,
} from "@dravya/shared";
import { z } from "zod";

/**
 * GET /api/morning-bundle. The shared package publishes the row shapes; the response envelope is assembled
 * by the API and validated here so a bad payload never reaches SQLite.
 */
export const MorningBundleResponseSchema = z.strictObject({
  products: z.array(ProductCatalogItemSchema),
  launchSurveys: z.array(LaunchSurveySummarySchema),
  doctors: z.record(z.uuid(), DoctorBundleMetadataSchema),
});
export type MorningBundleResponse = z.output<typeof MorningBundleResponseSchema>;

export type { DoctorBundleMetadata, LaunchSurveySummary, ProductCatalogItem };
