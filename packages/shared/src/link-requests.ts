import { z } from "zod";
import { ChemistLinkTierSchema } from "./entity-links.ts";
import { CursorPaginationQuerySchema } from "./pagination.ts";

/**
 * Doctor <-> Chemist link requests (drizzle/0013, 0014).
 *
 * An MR never links an approved doctor and chemist directly: they file a request (with the tier they want)
 * that sits in PENDING_APPROVAL until the MR's ASM approves (an ACTIVE doctor_chemist_links row is then
 * written) or rejects it. The database measures the distance (<= 200 m for every tier). Every object is
 * strict: unknown keys (status, requested_by, decided_by, distance_meters, ...) -> 400.
 */

export const LINK_REQUEST_STATUSES = ["PENDING_APPROVAL", "APPROVED", "REJECTED"] as const;
export const LinkRequestStatusSchema = z.enum(LINK_REQUEST_STATUSES);
export type LinkRequestStatus = z.infer<typeof LinkRequestStatusSchema>;

/** `link_tier` defaults to SECONDARY; PRIMARY is refused while the doctor already has an ACTIVE PRIMARY. */
export const CreateLinkRequestSchema = z.strictObject({
  doctor_id: z.uuid(),
  chemist_id: z.uuid(),
  link_tier: ChemistLinkTierSchema.default("SECONDARY"),
});
export type CreateLinkRequest = z.output<typeof CreateLinkRequestSchema>;

export const RejectLinkRequestSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export type RejectLinkRequest = z.output<typeof RejectLinkRequestSchema>;

export const ListLinkRequestsQuerySchema = CursorPaginationQuerySchema.extend({
  cursor: z.uuid().optional(),
  status: LinkRequestStatusSchema.optional(),
});
export type ListLinkRequestsQuery = z.output<typeof ListLinkRequestsQuerySchema>;

export const ApproveLinkRequestSchema = z.strictObject({});
export type ApproveLinkRequest = z.output<typeof ApproveLinkRequestSchema>;
