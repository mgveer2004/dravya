import type { MeBootstrapResponse } from "@dravya/shared";
import type { MyTerritoriesResponse } from "../api/read-models";

const withExtra = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names[0]} +${names.length - 1}`);

/**
 * The header territory pill.
 *   MR:  `<Area> • <N> Micro-Areas`, or `Benched • No Area` when no Area is assigned
 *   ASM: the Zone name(s) they run
 * `territory` is the cached GET /api/my-territories snapshot (optional: only the micro-area count and ASM zone names need it).
 */
export function resolveTerritoryLabel(
  role: "MR" | "ASM",
  bootstrap: MeBootstrapResponse | null,
  territory: MyTerritoriesResponse | null,
): string | null {
  if (role === "MR") {
    if (bootstrap?.territory.is_benched) return "Benched • No Area";
    const areas = territory?.role === "MR" ? territory.areas : [];
    const names = areas.length > 0 ? areas.map((a) => a.name) : (bootstrap?.territory.areas ?? []).map((a) => a.name);
    if (names.length === 0) return null;
    const microAreas = areas.reduce((sum, area) => sum + area.micro_areas.length, 0);
    return areas.length > 0 ? `${withExtra(names)} • ${microAreas} Micro-Area${microAreas === 1 ? "" : "s"}` : withExtra(names);
  }

  const zones = territory?.role === "ASM" ? territory.zones.map((z) => z.name) : [];
  if (zones.length > 0) return withExtra(zones);
  const zoneCount = bootstrap?.territory.zone_count ?? 0;
  return zoneCount > 0 ? `${zoneCount} Zone${zoneCount === 1 ? "" : "s"}` : null;
}

export function firstName(fullName: string | null | undefined): string {
  const trimmed = (fullName ?? "").trim();
  return trimmed === "" ? "" : (trimmed.split(/\s+/)[0] ?? "");
}
