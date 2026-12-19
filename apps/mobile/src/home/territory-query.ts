import type { Query, QueryClient } from "@tanstack/react-query";
import type { TerritorySnapshot } from "../api/read-models";
import type { Loaded } from "../sync/home-data";

export const TERRITORY_STALE_MS = 5 * 60_000;

export const territoryQueryKey = (userId: string | null) => ["territory", userId] as const;

/** Server data stays fresh for 5 minutes. An offline fallback to the encrypted snapshot is stale at once, so it is re-fetched. */
export function territoryStaleTime(query: Pick<Query<Loaded<TerritorySnapshot>>, "state">): number {
  return query.state.data?.fromCache ? 0 : TERRITORY_STALE_MS;
}

/**
 * The morning prefetch's GET /api/my-territories, through the same React Query entry Home's `useTerritory()` reads: a
 * request already in flight is joined and a fresh answer is reused, so login fires the endpoint once.
 */
export async function fetchSharedTerritory(
  queryClient: QueryClient,
  userId: string,
  load: (userId: string) => Promise<Loaded<TerritorySnapshot>>,
): Promise<TerritorySnapshot> {
  const loaded = await queryClient.fetchQuery({
    queryKey: territoryQueryKey(userId),
    queryFn: () => load(userId),
    staleTime: territoryStaleTime,
    retry: false,
  });
  return loaded.data;
}
