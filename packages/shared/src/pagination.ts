import { z } from "zod";

export const PAGINATION_DEFAULT_LIMIT = 50;
export const PAGINATION_MAX_LIMIT = 100;

/**
 * Keyset pagination query contract for every unbounded collection endpoint.
 * Values arrive as query-string text, so `limit` is coerced; anything above
 * the hard cap is rejected (400) rather than silently clamped.
 */
export const CursorPaginationQuerySchema = z.strictObject({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PAGINATION_MAX_LIMIT)
    .default(PAGINATION_DEFAULT_LIMIT),
  cursor: z.string().trim().min(1).max(512).optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

export type CursorPaginationQuery = z.output<typeof CursorPaginationQuerySchema>;

export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
};
