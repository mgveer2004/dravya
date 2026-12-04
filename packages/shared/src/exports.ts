import { z } from "zod";

/**
 * Step 3E streamed CEO bulk exports (HTTPS REST only, CEO only, never WSS):
 *
 *   GET /api/exports/entities
 *   GET /api/exports/visits?from=&to=
 *   GET /api/exports/stock-checks?from=&to=
 *   GET /api/exports/team-performance?from=&to=
 *
 * Every response is `text/csv`, keyset-streamed 500 rows at a time. `from` / `to` are inclusive Asia/Kolkata
 * dates, both required, at most 365 days apart (inclusive).
 */
export const EXPORT_MAX_RANGE_DAYS = 365;
export const EXPORT_PAGE_SIZE = 500;

const DAY_MS = 86_400_000;
const exportDateSchema = z.iso.date();

/** `entities` is a point-in-time dump: no parameters. */
export const ExportEntitiesQuerySchema = z.strictObject({});

export const ExportRangeQuerySchema = z
  .strictObject({
    from: exportDateSchema,
    to: exportDateSchema,
  })
  .refine((q) => q.from <= q.to, { path: ["to"], message: "`to` must not be before `from`" })
  .refine((q) => (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / DAY_MS + 1 <= EXPORT_MAX_RANGE_DAYS, {
    path: ["to"],
    message: `Range cannot exceed ${EXPORT_MAX_RANGE_DAYS} days`,
  });
export type ExportRangeQuery = z.output<typeof ExportRangeQuerySchema>;
