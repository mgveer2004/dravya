import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { directoryEndpoints, endpoints } from "../../services/runtime";
import { useDirectoryData } from "../directory/use-directory-data";
import { buildDetailHeader, buildLinkedChemistRows, fetchDetailEntity, resolveDetailEntity } from "./detail-model";
import { createRecapLoader, fetchVisitRecaps, IDLE_RECAP_STATE, type RecapState } from "./recap-loader";
import type { RecapTarget } from "./screen-model";

const DETAIL_ENTITY_KEY = "activity-log-entity";

/**
 * One full-screen Activity Log: the entity (GET /api/doctors|chemists/:id, else the cached Directory row offline) and its
 * last 8 visits (one request; `<` / `>` page locally). Pull-to-refresh re-reads both.
 */
export function useActivityLogDetail(target: RecapTarget | null) {
  const directory = useDirectoryData();
  const entityQuery = useQuery({
    queryKey: [DETAIL_ENTITY_KEY, target?.kind, target?.id],
    enabled: target !== null,
    retry: 1,
    queryFn: ({ signal }) => fetchDetailEntity(directoryEndpoints, target as RecapTarget, signal),
  });

  const [recaps, setRecaps] = useState<RecapState>(IDLE_RECAP_STATE);
  const [loader] = useState(() =>
    createRecapLoader({
      fetchRecaps: (recapTarget, signal) => fetchVisitRecaps(endpoints, recapTarget, signal),
      onChange: setRecaps,
    }),
  );

  useEffect(() => {
    if (target) void loader.load(target);
    return () => loader.cancel();
  }, [loader, target]);

  const { refetch } = entityQuery;
  const refresh = useCallback(() => {
    void refetch();
    void loader.refresh();
  }, [refetch, loader]);

  const entity = target ? resolveDetailEntity(target, entityQuery.data, directory.doctors, directory.chemists) : null;

  return {
    header: target ? buildDetailHeader(target, entity, recaps.list) : null,
    linkedChemists: buildLinkedChemistRows(entity, directory.chemists),
    recaps,
    older: loader.older,
    newer: loader.newer,
    retry: () => void loader.retry(),
    refresh,
    refreshing: recaps.refreshing || entityQuery.isRefetching,
  };
}
