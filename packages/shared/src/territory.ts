import { z } from "zod";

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
