import { useCallback, useMemo, useState } from "react";
import { useTerritory } from "../../home/use-home-data";
import { useDirectoryData } from "../directory/use-directory-data";
import {
  ALL_MICRO_AREAS,
  buildMicroAreaChips,
  countByKind,
  filterActivityEntities,
  filtersActive,
  resolveMicroAreaChip,
  type KindFilter,
} from "./activity-logs-helpers";
import { buildActivityEntities, buildTerritoryHeader, resolveListState } from "./screen-model";

/**
 * The MR's doctors and chemists from the Directory source (live lists, or the encrypted snapshot when offline) and the
 * assigned Areas from GET /api/my-territories. Every filter runs on the device, so chips and search are instant.
 */
export function useActivityLogs() {
  const directory = useDirectoryData();
  const { loaded: territory, refetch: refetchTerritory } = useTerritory();
  const [kind, setKind] = useState<KindFilter>("ALL");
  const [chipChoice, setChipChoice] = useState(ALL_MICRO_AREAS);
  const [query, setQuery] = useState("");

  const entities = useMemo(() => buildActivityEntities(directory.doctors, directory.chemists), [directory.doctors, directory.chemists]);
  const chips = useMemo(() => buildMicroAreaChips(entities), [entities]);
  const microArea = resolveMicroAreaChip(chips, chipChoice);
  const visible = filterActivityEntities(entities, { microArea, kind, query });
  const kindCounts = countByKind(entities, microArea);
  const header = buildTerritoryHeader(territory?.data ?? null, entities);
  const listState = resolveListState({ loading: directory.isLoading, failed: directory.error !== null, total: entities.length, shown: visible.length });

  const { refetch } = directory;
  const refresh = useCallback(() => {
    void refetch();
    void refetchTerritory();
  }, [refetch, refetchTerritory]);

  const resetFilters = useCallback(() => {
    setChipChoice(ALL_MICRO_AREAS);
    setKind("ALL");
    setQuery("");
  }, []);

  return {
    header,
    chips,
    microArea,
    setMicroArea: setChipChoice,
    kind,
    setKind,
    kindCounts,
    query,
    setQuery,
    visible,
    listState,
    filtersActive: filtersActive({ microArea, kind, query }),
    resetFilters,
    fromCache: directory.fromCache,
    refreshing: directory.isRefreshing && !directory.isLoading,
    refresh,
  };
}
