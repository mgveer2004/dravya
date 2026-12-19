import { compareByName } from "../directory/entries";
import { formatIstDateLabel, formatIstTime, getCurrentIstDateString } from "../../utils/ist-date";

/* -------------------------------------------------------------------------- */
/* Entity list: Micro-Area chips, type filter, name search                    */
/* -------------------------------------------------------------------------- */

export type ActivityEntityKind = "doctor" | "chemist";

/** One Doctor or Chemist row of the Activity Logs list. */
export type ActivityEntity = {
  key: string;
  kind: ActivityEntityKind;
  id: string;
  name: string;
  microAreaId: string;
  microAreaName: string;
  areaId: string | null;
  areaName: string | null;
  /** Specialty / clinic class for a doctor, customer status for a chemist. */
  detail: string | null;
};

export const ALL_MICRO_AREAS = "ALL";

export const KIND_FILTERS = ["ALL", "DOCTOR", "CHEMIST"] as const;
export type KindFilter = (typeof KIND_FILTERS)[number];
export const KIND_FILTER_LABEL: Record<KindFilter, string> = { ALL: "All", DOCTOR: "Doctors", CHEMIST: "Chemists" };

export type MicroAreaChip = { value: string; label: string; count: number };

export type ActivityFilters = { microArea: string; kind: KindFilter; query: string };

const compareLabel = (a: string, b: string): number => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });

export const normalizeQuery = (query: string): string => query.trim().replace(/\s+/g, " ").toLowerCase();

/** `All` (every entity) first, then one chip per Micro-Area with its entity count, A -> Z. */
export function buildMicroAreaChips(entities: readonly ActivityEntity[]): MicroAreaChip[] {
  const byId = new Map<string, MicroAreaChip>();
  for (const entity of entities) {
    const chip = byId.get(entity.microAreaId);
    if (chip) chip.count += 1;
    else byId.set(entity.microAreaId, { value: entity.microAreaId, label: entity.microAreaName, count: 1 });
  }
  const chips = [...byId.values()].sort((a, b) => compareLabel(a.label, b.label) || compareLabel(a.value, b.value));
  return [{ value: ALL_MICRO_AREAS, label: "All", count: entities.length }, ...chips];
}

/** The chosen chip while it still exists (the list can change on refresh), otherwise `All`. */
export function resolveMicroAreaChip(chips: readonly MicroAreaChip[], chosen: string): string {
  return chips.some((chip) => chip.value === chosen) ? chosen : ALL_MICRO_AREAS;
}

const matchesKind = (entity: ActivityEntity, kind: KindFilter): boolean =>
  kind === "ALL" || (kind === "DOCTOR" ? entity.kind === "doctor" : entity.kind === "chemist");

/** Micro-Area, then Doctors / Chemists, then a case-insensitive name search; A -> Z by name (honorifics ignored). */
export function filterActivityEntities(entities: readonly ActivityEntity[], filters: ActivityFilters): ActivityEntity[] {
  const query = normalizeQuery(filters.query);
  return entities
    .filter((entity) => filters.microArea === ALL_MICRO_AREAS || entity.microAreaId === filters.microArea)
    .filter((entity) => matchesKind(entity, filters.kind))
    .filter((entity) => query === "" || normalizeQuery(entity.name).includes(query))
    .sort(compareByName);
}

/** Counts behind the `All / Doctors / Chemists` segments, inside the selected Micro-Area. */
export function countByKind(entities: readonly ActivityEntity[], microArea: string): Record<KindFilter, number> {
  const scoped = entities.filter((entity) => microArea === ALL_MICRO_AREAS || entity.microAreaId === microArea);
  const doctors = scoped.filter((entity) => entity.kind === "doctor").length;
  return { ALL: scoped.length, DOCTOR: doctors, CHEMIST: scoped.length - doctors };
}

export const filtersActive = (filters: ActivityFilters): boolean =>
  filters.microArea !== ALL_MICRO_AREAS || filters.kind !== "ALL" || normalizeQuery(filters.query) !== "";

/* -------------------------------------------------------------------------- */
/* Visit recap paging: `<` older, `>` newer                                    */
/* -------------------------------------------------------------------------- */

/** Recaps are served newest first: index 0 is the latest visit, `total - 1` the oldest loaded one. */
export function clampRecapIndex(index: number, total: number): number {
  if (total <= 0 || !Number.isFinite(index)) return 0;
  return Math.min(Math.max(0, Math.trunc(index)), total - 1);
}

export function recapStepState(index: number, total: number): { canGoOlder: boolean; canGoNewer: boolean } {
  const current = clampRecapIndex(index, total);
  return { canGoOlder: current < total - 1, canGoNewer: current > 0 };
}

/** `<`: one visit older (index + 1); stays on the oldest loaded visit. */
export const stepOlder = (index: number, total: number): number => clampRecapIndex(index + 1, total);

/** `>`: one visit newer (index - 1); stays on the latest visit. */
export const stepNewer = (index: number, total: number): number => clampRecapIndex(index - 1, total);

/** `Latest · 1 of 8` on the newest visit, otherwise `3 of 8`. */
export function recapCounterLabel(index: number, total: number): string {
  if (total <= 0) return "";
  const current = clampRecapIndex(index, total);
  const counter = `${current + 1} of ${total}`;
  return current === 0 ? `Latest · ${counter}` : counter;
}

/** `Fri, 18 Dec 2026` in IST for an ISO instant. */
export function formatRecapDate(isoTimestamp: string): string {
  const instant = new Date(isoTimestamp);
  if (Number.isNaN(instant.getTime())) return "—";
  const istDate = getCurrentIstDateString(instant);
  return `${formatIstDateLabel(istDate)} ${istDate.slice(0, 4)}`;
}

/** `11:49 PM` in IST. */
export const formatRecapTime = (isoTimestamp: string): string => formatIstTime(isoTimestamp);
