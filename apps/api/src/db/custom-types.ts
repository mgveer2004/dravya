import { customType } from "drizzle-orm/pg-core";

/**
 * PostGIS `geography(Point, 4326)` living in the Supabase `extensions` schema.
 * Reads return the driver's EWKB hex string; pins are written via latitude/longitude columns.
 *
 * drizzle-kit only emits types unquoted when they start with a built-in name it knows
 * (`geometry` yes, `geography` no), so newly generated migrations adding a column of this
 * type must be hand-corrected to `extensions.geography(Point, 4326)`.
 */
export const geographyPoint = customType<{ data: string; driverData: string }>({
  dataType() {
    return "extensions.geography(Point, 4326)";
  },
});
