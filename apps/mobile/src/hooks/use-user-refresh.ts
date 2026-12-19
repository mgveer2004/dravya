import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Pull-to-refresh state that only a user pull turns on. Background revalidation (mount, focus, invalidation) never
 * spins the RefreshControl. Failures are left to the query's own error state. The returned `refresh` is stable.
 */
export function useUserRefresh(refetch: () => Promise<unknown>): { refreshing: boolean; refresh: () => Promise<void> } {
  const [refreshing, setRefreshing] = useState(false);
  const latest = useRef(refetch);
  useEffect(() => {
    latest.current = refetch;
  });
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await latest.current();
    } catch {
      // The query keeps the error; the screen renders it.
    } finally {
      setRefreshing(false);
    }
  }, []);
  return { refreshing, refresh };
}
