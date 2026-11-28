import { z } from "zod";
import { ApprovalDecisionSchema } from "./enums.ts";
import { CursorPaginationQuerySchema } from "./pagination.ts";

/**
 * Territory hierarchy, top to bottom (drizzle/0006_region_zone_area_micro_area.sql):
 *
 *   State (Senior Manager) → Region = city (RBM, via region_rbm_assignments) → Zone (ASM, optional)
 *   → Area (MR, via area_assignments; e.g. BLR-JAY-01) → Micro-Area (block / layout) → Doctor / Chemist
 *
 * An Area always belongs to a Region and starts ungrouped (zone_id NULL) until the RBM places it in
 * a Zone of the same Region. Doctors and chemists hang off a Micro-Area, so moving an Area between
 * Zones or moving a Micro-Area to another Area (a split) never rewrites doctor or chemist rows.
 */
export const TERRITORY_LEVELS = ["STATE", "REGION", "ZONE", "AREA", "MICRO_AREA"] as const;
export type TerritoryLevel = (typeof TERRITORY_LEVELS)[number];

/** Region (city) code: the first segment of every Area code, e.g. BLR. */
export const REGION_CODE_PATTERN = "^[A-Z]{2,4}$";

/** Area code REGION-AREA-NN with an optional split suffix: BLR-JAY-01, then BLR-JAY-01A / BLR-JAY-01B. */
export const AREA_CODE_PATTERN = "^[A-Z]{2,4}-[A-Z]{2,4}-[0-9]{2}[A-Z]?$";

export const RegionCodeSchema = z.string().regex(new RegExp(REGION_CODE_PATTERN));
export const AreaCodeSchema = z.string().regex(new RegExp(AREA_CODE_PATTERN));

export type RegionCode = z.infer<typeof RegionCodeSchema>;
export type AreaCode = z.infer<typeof AreaCodeSchema>;

/* ========================================================================== */
/* Territory API contracts (Step 3A). Every object is strict: unknown keys -> 400. */
/* ========================================================================== */

export const IdParamsSchema = z.strictObject({ id: z.uuid() });
export const CityIdParamsSchema = z.strictObject({ cityId: z.uuid() });
export const ZoneIdParamsSchema = z.strictObject({ zoneId: z.uuid() });
export const AreaIdParamsSchema = z.strictObject({ areaId: z.uuid() });

const territoryCursorQuery = CursorPaginationQuerySchema.extend({ cursor: z.uuid().optional() });

/** GET /api/geography/states takes no parameters. */
export const ListStatesQuerySchema = z.strictObject({});
export const ListCitiesQuerySchema = territoryCursorQuery.extend({ stateId: z.uuid().optional() });
export const ListRegionAreasQuerySchema = territoryCursorQuery;
export const ListZonesQuerySchema = territoryCursorQuery.extend({ cityId: z.uuid().optional() });
export const ListMicroAreasQuerySchema = territoryCursorQuery;
export const ListMrHistoryQuerySchema = territoryCursorQuery;
export const ListTerritorySplitsQuerySchema = territoryCursorQuery.extend({
  status: ApprovalDecisionSchema.optional(),
});
export const MyTerritoriesQuerySchema = z.strictObject({});

/** Exactly three uppercase letters; the middle segment of BLR-JYM-01. Lowercase input is upper-cased. */
export const AreaShortCodeSchema = z
  .string()
  .trim()
  .transform((raw) => raw.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/, "Must be exactly 3 letters"));

const areaNameSchema = z.string().trim().min(2).max(120);
const zoneNameSchema = z.string().trim().min(1).max(60);
const microAreaNameSchema = z.string().trim().min(1).max(120);
const uuidList = z.array(z.uuid()).min(1).max(100).refine((ids) => new Set(ids).size === ids.length, {
  message: "Ids must be unique",
});

/** PUT /api/regions/:cityId/rbm. Replacing a different RBM needs `reassign: true`; otherwise 409. */
export const AssignRegionRbmRequestSchema = z.strictObject({
  rbm_id: z.uuid(),
  reassign: z.boolean().optional(),
});
export type AssignRegionRbmRequest = z.output<typeof AssignRegionRbmRequestSchema>;

export const CreateAreaRequestSchema = z.strictObject({
  name: areaNameSchema,
  short_code: AreaShortCodeSchema.optional(),
});
export type CreateAreaRequest = z.output<typeof CreateAreaRequestSchema>;

export const UpdateAreaRequestSchema = z.strictObject({ name: areaNameSchema });
export type UpdateAreaRequest = z.output<typeof UpdateAreaRequestSchema>;

/** Omit `name` to get the next free "ZONE n" in the Region. */
export const CreateZoneRequestSchema = z.strictObject({ name: zoneNameSchema.optional() });
export type CreateZoneRequest = z.output<typeof CreateZoneRequestSchema>;

export const UpdateZoneRequestSchema = z.strictObject({ name: zoneNameSchema });
export type UpdateZoneRequest = z.output<typeof UpdateZoneRequestSchema>;

export const AssignZoneAsmRequestSchema = z.strictObject({ asm_id: z.uuid().nullable() });
export type AssignZoneAsmRequest = z.output<typeof AssignZoneAsmRequestSchema>;

export const AddAreasToZoneRequestSchema = z.strictObject({ area_ids: uuidList });
export type AddAreasToZoneRequest = z.output<typeof AddAreasToZoneRequestSchema>;

/** `zone_id: null` ungroups the Area back to its Region tray. */
export const MoveAreaZoneRequestSchema = z.strictObject({ zone_id: z.uuid().nullable() });
export type MoveAreaZoneRequest = z.output<typeof MoveAreaZoneRequestSchema>;

export const CreateMicroAreaRequestSchema = z.strictObject({ name: microAreaNameSchema });
export type CreateMicroAreaRequest = z.output<typeof CreateMicroAreaRequestSchema>;

export const UpdateMicroAreaRequestSchema = z.strictObject({ name: microAreaNameSchema });
export type UpdateMicroAreaRequest = z.output<typeof UpdateMicroAreaRequestSchema>;

/** POST /api/areas/:areaId/mr: assigns, or swaps in one step if another MR is active. */
export const AssignAreaMrRequestSchema = z.strictObject({ mr_id: z.uuid() });
export type AssignAreaMrRequest = z.output<typeof AssignAreaMrRequestSchema>;

export const CreateTerritorySplitRequestSchema = z.strictObject({
  source_area_id: z.uuid(),
  micro_area_ids: uuidList,
  new_area_name: areaNameSchema,
  new_area_short_code: AreaShortCodeSchema.optional(),
});
export type CreateTerritorySplitRequest = z.output<typeof CreateTerritorySplitRequestSchema>;

export const ApproveTerritorySplitRequestSchema = z.strictObject({});
export const RejectTerritorySplitRequestSchema = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export type RejectTerritorySplitRequest = z.output<typeof RejectTerritorySplitRequestSchema>;
