import type { MyTerritoriesResponse } from "../../api/read-models";
import type { ActivityEntity } from "./activity-logs-helpers";

/**
 * Top-right Area selector of Activity Logs. An MR may hold several Areas (Jayanagar + Basavanagudi); the list shows one
 * of them at a time (the first assigned Area by default), or every Area at once via `All Areas` when there are 2+.
 * Pure helpers, no React.
 */

export const ALL_AREAS = "ALL_AREAS";
export const ALL_AREAS_LABEL = "All Areas";
export const AREA_FALLBACK = "Unnamed Area";

export type ActivityArea = { id: string; name: string; microAreaIds: readonly string[] };

/** One row of the Area picker (and the summary line under the title). */
export type AreaSummary = { value: string; label: string; microAreaCount: number; doctorCount: number; chemistCount: number };

const compareLabel = (a: string, b: string): number => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });

/**
 * Assigned Areas from GET /api/my-territories (live, or its encrypted snapshot), in served order. Before that is known
 * (first offline launch) the Areas the doctors / chemists themselves carry are used, A -> Z.
 */
export function assignedAreas(territory: MyTerritoriesResponse | null, entities: readonly ActivityEntity[]): ActivityArea[] {
  if (territory?.role === "MR" && territory.areas.length > 0) {
    return territory.areas.map((area) => ({
      id: area.id,
      name: area.name.trim() || area.code.trim() || AREA_FALLBACK,
      microAreaIds: area.micro_areas.map((microArea) => microArea.id),
    }));
  }
  const byId = new Map<string, { name: string; microAreaIds: Set<string> }>();
  for (const entity of entities) {
    if (entity.areaId === null) continue;
    const area = byId.get(entity.areaId) ?? { name: entity.areaName?.trim() || AREA_FALLBACK, microAreaIds: new Set<string>() };
    area.microAreaIds.add(entity.microAreaId);
    byId.set(entity.areaId, area);
  }
  return [...byId.entries()]
    .map(([id, area]) => ({ id, name: area.name, microAreaIds: [...area.microAreaIds] }))
    .sort((a, b) => compareLabel(a.name, b.name) || compareLabel(a.id, b.id));
}

export const isMultiArea = (areas: readonly ActivityArea[]): boolean => areas.length > 1;

/** The chosen Area while still assigned; `All Areas` only with 2+ Areas; otherwise the first assigned Area. */
export function resolveAreaSelection(areas: readonly ActivityArea[], chosen: string | null): string {
  const first = areas[0];
  if (!first) return ALL_AREAS;
  if (chosen === ALL_AREAS && isMultiArea(areas)) return ALL_AREAS;
  return areas.some((area) => area.id === chosen) ? (chosen as string) : first.id;
}

/**
 * Rows of the selected Area. With 0 or 1 Area nothing is filtered (every row already belongs to it); with 2+ Areas a row
 * of another Area, or with no Area at all, is dropped so Areas never mix. `All Areas` keeps every row.
 */
export function scopeToAreaSelection(entities: readonly ActivityEntity[], areas: readonly ActivityArea[], selection: string): ActivityEntity[] {
  if (selection === ALL_AREAS || !isMultiArea(areas)) return [...entities];
  return entities.filter((entity) => entity.areaId === selection);
}

function summarize(value: string, label: string, microAreaIds: Iterable<string>, entities: readonly ActivityEntity[]): AreaSummary {
  const microAreas = new Set(microAreaIds);
  for (const entity of entities) microAreas.add(entity.microAreaId);
  const doctorCount = entities.filter((entity) => entity.kind === "doctor").length;
  return { value, label, microAreaCount: microAreas.size, doctorCount, chemistCount: entities.length - doctorCount };
}

/** Picker rows: `All Areas` first when there are 2+ Areas, then every assigned Area with its own counts. */
export function areaSummaries(areas: readonly ActivityArea[], entities: readonly ActivityEntity[]): AreaSummary[] {
  const rows = areas.map((area) => summarize(area.id, area.name, area.microAreaIds, scopeToAreaSelection(entities, areas, area.id)));
  if (!isMultiArea(areas)) return rows;
  return [summarize(ALL_AREAS, ALL_AREAS_LABEL, areas.flatMap((area) => area.microAreaIds), entities), ...rows];
}

/** Counts of the selected Area (or of every row when no Area is known yet). */
export function selectedAreaSummary(summaries: readonly AreaSummary[], selection: string, entities: readonly ActivityEntity[]): AreaSummary {
  return summaries.find((summary) => summary.value === selection) ?? summarize(ALL_AREAS, ALL_AREAS_LABEL, [], entities);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** `2 Micro-Areas · 15 Doctors · 7 Chemists`. */
export function areaCountsLine(summary: Pick<AreaSummary, "microAreaCount" | "doctorCount" | "chemistCount">): string {
  if (summary.microAreaCount + summary.doctorCount + summary.chemistCount === 0) return "No doctors or chemists yet";
  return [
    plural(summary.microAreaCount, "Micro-Area", "Micro-Areas"),
    plural(summary.doctorCount, "Doctor", "Doctors"),
    plural(summary.chemistCount, "Chemist", "Chemists"),
  ].join(" · ");
}
