import { z } from "zod";

/** DPDP Act 2023 erasure targets: external people who are not Dravya users. */
export const ERASURE_ENTITY_TYPES = ["DOCTOR", "CHEMIST"] as const;
export const ErasureEntityTypeSchema = z.enum(ERASURE_ENTITY_TYPES);
export type ErasureEntityType = z.infer<typeof ErasureEntityTypeSchema>;

export const ErasureRequestSchema = z.strictObject({
  entity_type: ErasureEntityTypeSchema,
  entity_id: z.uuid(),
});
export type ErasureRequest = z.output<typeof ErasureRequestSchema>;

export const ErasureResponseSchema = z.strictObject({
  entity_type: ErasureEntityTypeSchema,
  entity_id: z.uuid(),
  /** Id of the `ERASURE_EXECUTED` row written to `pii_access_audit` in the same transaction. */
  audit_id: z.uuid(),
  erased_at: z.iso.datetime({ offset: true }),
});
export type ErasureResponse = z.infer<typeof ErasureResponseSchema>;
