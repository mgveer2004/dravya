import type { MyTerritoriesResponse } from "../../api/read-models";
import {
  ALL_MICRO_AREAS,
  buildMicroAreaChips,
  countByKind,
  filterActivityEntities,
  resolveMicroAreaChip,
  type ActivityEntity,
  type KindFilter,
} from "./activity-logs-helpers";
import { areaCountsLine, areaSummaries, assignedAreas, isMultiArea, resolveAreaSelection, scopeToAreaSelection, selectedAreaSummary } from "./area-scope";
import { resolveListState } from "./screen-model";

/** The MR's Area pick (null = first assigned Area) and Micro-Area chip. */
export type AreaScopeChoice = { area: string | null; microArea: string };

export const INITIAL_AREA_SCOPE: AreaScopeChoice = { area: null, microArea: ALL_MICRO_AREAS };

/** Switching Area always lands on that Area's `All` chip, so a Micro-Area of the previous Area never lingers. */
export const chooseArea = (area: string): AreaScopeChoice => ({ area, microArea: ALL_MICRO_AREAS });

export const chooseMicroArea = (choice: AreaScopeChoice, microArea: string): AreaScopeChoice => ({ ...choice, microArea });

export type ActivityListInput = {
  entities: readonly ActivityEntity[];
  territory: MyTerritoriesResponse | null;
  choice: AreaScopeChoice;
  kind: KindFilter;
  query: string;
  loading: boolean;
  failed: boolean;
};

/** Everything the list screen renders: Area pill + picker rows, counts line, chips, type counts and the visible rows. */
export function buildActivityListView(input: ActivityListInput) {
  const areas = assignedAreas(input.territory, input.entities);
  const area = resolveAreaSelection(areas, input.choice.area);
  const scoped = scopeToAreaSelection(input.entities, areas, area);
  const areaOptions = areaSummaries(areas, input.entities);
  const summary = selectedAreaSummary(areaOptions, area, scoped);
  const chips = buildMicroAreaChips(scoped);
  const microArea = resolveMicroAreaChip(chips, input.choice.microArea);
  const visible = filterActivityEntities(scoped, { microArea, kind: input.kind, query: input.query });
  return {
    area,
    areaOptions,
    multiArea: isMultiArea(areas),
    summary,
    summaryLine: areaCountsLine(summary),
    chips,
    microArea,
    visible,
    kindCounts: countByKind(scoped, microArea),
    listState: resolveListState({ loading: input.loading, failed: input.failed, total: scoped.length, shown: visible.length }),
  };
}
