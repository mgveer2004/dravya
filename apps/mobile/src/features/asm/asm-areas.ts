import type { MyTerritoriesResponse } from "../../api/read-models";

export type AsmArea = { id: string; code: string; name: string };

/** The readable label of an Area: its name, or the code only when the name is blank. */
export const areaLabel = (area: { code: string; name: string }): string => area.name.trim() || area.code;

/** Area names per MR id from the ASM's zones. */
export function mrAreasFromTerritory(territory: MyTerritoriesResponse | null): Record<string, string[]> {
  const byMr: Record<string, string[]> = {};
  if (territory?.role !== "ASM") return byMr;
  for (const zone of territory.zones) {
    for (const area of zone.areas) {
      if (!area.mr) continue;
      byMr[area.mr.id] = [...(byMr[area.mr.id] ?? []), areaLabel(area)];
    }
  }
  return byMr;
}

/** Every Area across the ASM's zones; the /api/me bootstrap list until the territory query has answered. */
export function asmAreas(territory: MyTerritoriesResponse | null, fallback: readonly AsmArea[]): AsmArea[] {
  if (territory?.role !== "ASM") return [...fallback];
  return territory.zones.flatMap((zone) => zone.areas.map((area) => ({ id: area.id, code: area.code, name: area.name })));
}

/** Header pill: `Dev Jayanagar · +2 areas`, a single Area alone, or null with none. */
export function asmAreaSummary(areas: readonly { code: string; name: string }[]): string | null {
  const first = areas[0];
  if (!first) return null;
  const extra = areas.length - 1;
  return extra > 0 ? `${areaLabel(first)} · +${extra} area${extra === 1 ? "" : "s"}` : areaLabel(first);
}
