import type { MyTerritoriesResponse } from "../../api/read-models";

type AsmZone = Extract<MyTerritoriesResponse, { role: "ASM" }>["zones"][number];

export type AsmZoneArea = {
  id: string;
  /** Readable name, or the code when the name is blank. */
  name: string;
  /** Secondary code, null when it would just repeat `name`. */
  code: string | null;
  /** The assigned MR's user id, null when the Area is vacant. */
  mrId: string | null;
  mrName: string | null;
  /** Vacant: no MR assigned (`needs_mr`, or no MR name to show). */
  needsMr: boolean;
};

export type AsmZoneGroup = { zoneId: string; zoneLabel: string; regionName: string | null; areas: AsmZoneArea[] };

export type AsmZoneSummary = {
  /** `BLR-ZONE-1`, or `No Zone Assigned`. */
  primaryZoneLabel: string;
  /** Profile Territory row: every zone code, comma separated, or `Not assigned yet`. */
  territoryDisplay: string;
  totalAreas: number;
  /** Home / drawer pill: `BLR-ZONE-1 · 3 areas`, `BLR-ZONE-1 +1 · 8 areas`, or `No zone assigned`. */
  pillLabel: string;
  groups: AsmZoneGroup[];
};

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

const toCode = (value: string): string => value.trim().replace(/\s+/g, "-").replace(/-+/g, "-").toUpperCase();

/** `BLR` + `ZONE 1` is `BLR-ZONE-1`; a name already carrying the region prefix is not prefixed twice. */
export function formatZoneCode(zone: { name: string; region: { code: string | null } | null }): string {
  const name = toCode(zone.name);
  const region = toCode(zone.region?.code ?? "");
  if (!region) return name || "ZONE";
  if (!name) return region;
  return name === region || name.startsWith(`${region}-`) ? name : `${region}-${name}`;
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

function toZoneArea(area: AsmZone["areas"][number]): AsmZoneArea {
  const name = areaLabel(area);
  const code = area.code.trim();
  const mrName = area.mr?.full_name.trim() || null;
  return { id: area.id, name, code: code && code !== name ? code : null, mrId: area.mr?.id ?? null, mrName, needsMr: area.needs_mr || mrName === null };
}

/**
 * Zone pill, dropdown and Profile territory from the cached GET /api/my-territories answer. Null until the ASM payload
 * is known, so a loading screen never claims "No zone assigned". Zones keep the server order (city, then zone name).
 */
export function asmZoneSummary(territory: MyTerritoriesResponse | null): AsmZoneSummary | null {
  if (territory?.role !== "ASM") return null;
  const groups = territory.zones.map(
    (zone): AsmZoneGroup => ({
      zoneId: zone.id,
      zoneLabel: formatZoneCode(zone),
      regionName: zone.region.name?.trim() || null,
      areas: zone.areas.map(toZoneArea).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })),
    }),
  );
  const totalAreas = groups.reduce((sum, group) => sum + group.areas.length, 0);
  const first = groups[0];
  if (!first) {
    return { primaryZoneLabel: "No Zone Assigned", territoryDisplay: "Not assigned yet", totalAreas: 0, pillLabel: "No zone assigned", groups };
  }
  const extraZones = groups.length - 1;
  return {
    primaryZoneLabel: first.zoneLabel,
    territoryDisplay: groups.map((group) => group.zoneLabel).join(", "),
    totalAreas,
    pillLabel: `${first.zoneLabel}${extraZones > 0 ? ` +${extraZones}` : ""} · ${plural(totalAreas, "area")}`,
    groups,
  };
}
