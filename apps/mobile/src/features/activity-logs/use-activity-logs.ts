import { useCallback, useMemo, useState } from "react";
import { useTerritory } from "../../home/use-home-data";
import { useDirectoryData } from "../directory/use-directory-data";
import { ALL_MICRO_AREAS, filtersActive, type KindFilter } from "./activity-logs-helpers";
import { buildActivityListView, chooseArea, chooseMicroArea, INITIAL_AREA_SCOPE } from "./list-view";
import { buildActivityEntities } from "./screen-model";

/**
 * The MR's doctors and chemists from the Directory source (live lists, or the encrypted snapshot when offline) and the
 * assigned Areas from GET /api/my-territories. One Area is shown at a time (the first by default, or `All Areas`); every
 * filter runs on the device, so the Area switch, chips and search are instant.
 */
export function useActivityLogs() {
  const directory = useDirectoryData();
  const { loaded: territory, refetch: refetchTerritory } = useTerritory();
  const [choice, setChoice] = useState(INITIAL_AREA_SCOPE);
  const [kind, setKind] = useState<KindFilter>("ALL");
  const [query, setQuery] = useState("");

  const entities = useMemo(() => buildActivityEntities(directory.doctors, directory.chemists), [directory.doctors, directory.chemists]);
  const view = buildActivityListView({
    entities,
    territory: territory?.data ?? null,
    choice,
    kind,
    query,
    loading: directory.isLoading,
    failed: directory.error !== null,
  });

  const selectArea = useCallback((area: string) => setChoice(chooseArea(area)), []);
  const setMicroArea = useCallback((microArea: string) => setChoice((current) => chooseMicroArea(current, microArea)), []);

  const { refresh: refreshDirectory } = directory;
  const refresh = useCallback(() => {
    void refreshDirectory();
    void refetchTerritory();
  }, [refreshDirectory, refetchTerritory]);

  const resetFilters = useCallback(() => {
    setChoice((current) => chooseMicroArea(current, ALL_MICRO_AREAS));
    setKind("ALL");
    setQuery("");
  }, []);

  return {
    ...view,
    selectArea,
    setMicroArea,
    kind,
    setKind,
    query,
    setQuery,
    filtersActive: filtersActive({ microArea: view.microArea, kind, query }),
    resetFilters,
    fromCache: directory.fromCache,
    refreshing: directory.isRefreshing,
    refresh,
  };
}
