import { z } from "zod";

/**
 * Building blocks shared by the Step 4.5 doctor visit form and chemist audit form.
 * Kept free of imports from `visits.ts` so `visits.ts` can safely re-export the execution modules.
 *
 * Execution forms use camelCase keys (they are nested inside a visit payload by a later pass); the older
 * sync payloads keep their snake_case keys untouched.
 */

/** Device timestamp with an explicit offset (same format as `IsoInstantSchema` in `visits.ts`). */
export const FormTimestampSchema = z.iso.datetime({ offset: true });

/** A private note the Medical Representative keeps for themselves (never shown to the doctor or chemist). */
export const PRIVATE_NOTE_MAX_LENGTH = 100;
export const PrivateNoteSchema = z.string().trim().min(1).max(PRIVATE_NOTE_MAX_LENGTH);

/** Hard cap on shelf stock rows in one submission. */
export const SHELF_STOCK_MAX_ROWS = 100;

export const SHELF_STOCK_STATUSES = ["IN_STOCK", "LOW", "OUT_OF_STOCK", "NEVER_STOCKED"] as const;
export const ShelfStockStatusSchema = z.enum(SHELF_STOCK_STATUSES);
export type ShelfStockStatus = z.infer<typeof ShelfStockStatusSchema>;

/** One product's shelf stock row; shared by the chemist audit and the dispensing doctor's clinic stock. */
export const ShelfStockSchema = z.strictObject({
  productId: z.uuid(),
  status: ShelfStockStatusSchema,
  shelfUnits: z.number().int().min(0).max(10_000).nullable().optional(),
});
export type ShelfStock = z.output<typeof ShelfStockSchema>;

/** A list of shelf stock rows with at most one row per product. */
export const ShelfStockListSchema = z
  .array(ShelfStockSchema)
  .max(SHELF_STOCK_MAX_ROWS)
  .refine((rows) => new Set(rows.map((row) => row.productId)).size === rows.length, {
    message: "A product can appear only once in the shelf stock",
  });

/** Upper bound for a Point of Business amount in rupees (guards against typos such as an extra zero run). */
export const POB_AMOUNT_INR_MAX = 100_000_000;
export const PobAmountInrSchema = z.number().positive().max(POB_AMOUNT_INR_MAX);

/** `formSubmittedAt` must not be earlier than `formOpenedAt`. */
export const isFormTimeOrdered = (form: { formOpenedAt: string; formSubmittedAt: string }) =>
  Date.parse(form.formSubmittedAt) >= Date.parse(form.formOpenedAt);

export const FORM_TIME_ORDER_ISSUE = {
  path: ["formSubmittedAt"],
  message: "formSubmittedAt must not be earlier than formOpenedAt",
};
