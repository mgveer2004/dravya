import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { directoryEndpoints, endpoints } from "../../services/runtime";
import { useCachedDirectory } from "../directory/use-directory-data";
import { buildDetailHeader, buildLinkedChemistRows, fetchDetailEntity, resolveDetailEntity } from "./detail-model";
import { createRecapLoader, fetchVisitRecaps, IDLE_RECAP_STATE, type RecapState } from "./recap-loader";
import type { RecapTarget } from "./screen-model";

const DETAIL_ENTITY_KEY = "activity-log-entity";
const DETAIL_ENTITY_STALE_MS = 5 * 60_000;

/**
 * One full-screen Activity Log: the entity (GET /api/doctors|chemists/:id, else the Directory row already on the phone)
 * and its last 8 visits (one request; `<` / `>` page locally). Linked chemists come from the on-device Directory, so
 * opening a log never downloads the full doctor and chemist lists. Pull-to-refresh re-reads the entity and its visits.
 */
export function useActivityLogDetail(target: RecapTarget | null) {
  const directory = useCachedDirectory();
  const entityQuery = useQuery({
    queryKey: [DETAIL_ENTITY_KEY, target?.kind, target?.id],
    enabled: target !== null,
    retry: 1,
    staleTime: DETAIL_ENTITY_STALE_MS,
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

  const { refreshing: entityRefreshing, refresh: refreshEntity } = useUserRefresh(entityQuery.refetch);
  const refresh = useCallback(() => {
    void refreshEntity();
    void loader.refresh();
  }, [refreshEntity, loader]);

  const entity = target ? resolveDetailEntity(target, entityQuery.data, directory.doctors, directory.chemists) : null;

  return {
    header: target ? buildDetailHeader(target, entity, recaps.list) : null,
    linkedChemists: buildLinkedChemistRows(entity, directory.chemists),
    recaps,
    older: loader.older,
    newer: loader.newer,
    retry: () => void loader.retry(),
    refresh,
    refreshing: recaps.refreshing || entityRefreshing,
  };
}
