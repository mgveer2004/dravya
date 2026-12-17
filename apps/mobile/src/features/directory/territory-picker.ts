import type { CityOption, StateOption } from "../../api/directory-models";
import type { MyTerritoriesResponse } from "../../api/read-models";

/**
 * DB-driven cascade State -> City -> Area -> Micro-Area, scoped to the MR's assigned Areas.
 *  - States and Cities come from GET /api/geography/states|cities (RLS-limited to the caller),
 *  - Areas and Micro-Areas come from GET /api/my-territories (the MR's own assignments).
 * An option is offered only if at least one of the MR's Areas sits beneath it, so nothing outside the territory shows.
 */

export type PickerMicroArea = { id: string; name: string };
export type PickerArea = { id: string; code: string; name: string; cityId: string; microAreas: PickerMicroArea[] };
/** A geography city, or (offline) one rebuilt from a cached Area's region, whose State is then unknown. */
export type PickerCity = Pick<CityOption, "id" | "name"> & { state_id: string | null };

export type TerritoryTree = {
  states: StateOption[];
  cities: PickerCity[];
  areas: PickerArea[];
};

export type TerritorySelection = {
  stateId: string | null;
  cityId: string | null;
  areaId: string | null;
  microAreaId: string | null;
};

export const EMPTY_SELECTION: TerritorySelection = { stateId: null, cityId: null, areaId: null, microAreaId: null };

export function areasFromTerritories(territories: MyTerritoriesResponse | null): PickerArea[] {
  if (!territories || territories.role !== "MR") return [];
  return territories.areas
    .map((area) => ({
      id: area.id,
      code: area.code,
      name: area.name,
      cityId: area.region.id,
      microAreas: [...area.micro_areas].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" })),
    }));
}

export function buildTerritoryTree(states: readonly StateOption[], cities: readonly PickerCity[], areas: readonly PickerArea[]): TerritoryTree {
  const cityIdsWithAreas = new Set(areas.map((area) => area.cityId));
  const usableCities = cities.filter((city) => cityIdsWithAreas.has(city.id));
  const stateIdsWithCities = new Set(usableCities.map((city) => city.state_id));
  return {
    states: states.filter((state) => stateIdsWithCities.has(state.id)),
    cities: usableCities,
    areas: [...areas],
  };
}

/**
 * Offline fallback when the geography endpoints are unreachable: the MR's Areas and Micro-Areas come from the cached
 * /api/my-territories snapshot and each Area's region stands in for its City. State is unknown, so the read-only summary
 * shows the City alone; submitting only needs the Micro-Area, so Add Doctor / Add Chemist still queue offline.
 */
export function buildOfflineTerritoryTree(territories: MyTerritoriesResponse | null): TerritoryTree | null {
  const areas = areasFromTerritories(territories);
  if (areas.length === 0 || !territories || territories.role !== "MR") return null;
  const cities = new Map<string, PickerCity>();
  for (const area of territories.areas) {
    if (!cities.has(area.region.id)) cities.set(area.region.id, { id: area.region.id, name: area.region.name ?? "", state_id: null });
  }
  return { states: [], cities: [...cities.values()], areas };
}

export const citiesInState = (tree: TerritoryTree, stateId: string | null): PickerCity[] =>
  stateId === null ? [] : tree.cities.filter((city) => city.state_id === stateId);

export const areasInCity = (tree: TerritoryTree, cityId: string | null): PickerArea[] =>
  cityId === null ? [] : tree.areas.filter((area) => area.cityId === cityId);

export const microAreasInArea = (tree: TerritoryTree, areaId: string | null): PickerMicroArea[] =>
  tree.areas.find((area) => area.id === areaId)?.microAreas ?? [];

/**
 * Applies one pick and clears everything beneath it. Levels with exactly one option are selected automatically, so an
 * MR with a single Area lands straight on the Micro-Area choice.
 */
export function selectTerritory(tree: TerritoryTree, current: TerritorySelection, level: keyof TerritorySelection, id: string): TerritorySelection {
  let next: TerritorySelection = { ...current };
  if (level === "stateId") next = { stateId: id, cityId: null, areaId: null, microAreaId: null };
  if (level === "cityId") next = { ...current, cityId: id, areaId: null, microAreaId: null };
  if (level === "areaId") next = { ...current, areaId: id, microAreaId: null };
  if (level === "microAreaId") next = { ...current, microAreaId: id };
  return autoSelectSingles(tree, next);
}

export function autoSelectSingles(tree: TerritoryTree, selection: TerritorySelection): TerritorySelection {
  const next = { ...selection };
  if (next.stateId === null && tree.states.length === 1) next.stateId = tree.states[0]!.id;
  const cities = citiesInState(tree, next.stateId);
  if (next.cityId === null && cities.length === 1) next.cityId = cities[0]!.id;
  const areas = areasInCity(tree, next.cityId);
  if (next.areaId === null && areas.length === 1) next.areaId = areas[0]!.id;
  const microAreas = microAreasInArea(tree, next.areaId);
  if (next.microAreaId === null && microAreas.length === 1) next.microAreaId = microAreas[0]!.id;
  return next;
}

export const isTerritoryComplete = (selection: TerritorySelection): boolean => selection.microAreaId !== null;

/**
 * Area-first selection: the MR picks one of their own Areas and State + City are derived from it (read-only), so the
 * form never offers a State or City the MR is not assigned to. The Micro-Area is cleared unless the Area has only one.
 */
export function selectArea(tree: TerritoryTree, current: TerritorySelection, areaId: string): TerritorySelection {
  const area = tree.areas.find((candidate) => candidate.id === areaId);
  if (!area) return current;
  if (current.areaId === areaId) return current;
  const city = tree.cities.find((candidate) => candidate.id === area.cityId);
  const microAreas = area.microAreas;
  return {
    stateId: city?.state_id ?? null,
    cityId: area.cityId,
    areaId,
    microAreaId: microAreas.length === 1 ? microAreas[0]!.id : null,
  };
}

/** Locks the Area when the MR has exactly one, and fills State + City from whichever Area is selected. */
export function autoSelectArea(tree: TerritoryTree, selection: TerritorySelection): TerritorySelection {
  if (selection.areaId === null) {
    return tree.areas.length === 1 ? selectArea(tree, selection, tree.areas[0]!.id) : selection;
  }
  const area = tree.areas.find((candidate) => candidate.id === selection.areaId);
  if (!area) return { ...EMPTY_SELECTION };
  const city = tree.cities.find((candidate) => candidate.id === area.cityId);
  const microAreas = area.microAreas;
  const microAreaValid = selection.microAreaId !== null && microAreas.some((microArea) => microArea.id === selection.microAreaId);
  return {
    stateId: city?.state_id ?? selection.stateId,
    cityId: area.cityId,
    areaId: area.id,
    microAreaId: microAreaValid ? selection.microAreaId : microAreas.length === 1 ? microAreas[0]!.id : null,
  };
}

/** "Karnataka · Bengaluru" for the read-only summary line; null until an Area is chosen. */
export function stateCityLabel(tree: TerritoryTree, selection: TerritorySelection): string | null {
  if (selection.areaId === null) return null;
  const city = tree.cities.find((candidate) => candidate.id === selection.cityId);
  const state = tree.states.find((candidate) => candidate.id === (city?.state_id ?? selection.stateId));
  const parts = [state?.name, city?.name].filter((part): part is string => typeof part === "string" && part.length > 0);
  return parts.length > 0 ? parts.join(" · ") : null;
}
