import { useCallback, useEffect, useMemo, useState } from "react";
import { useMorningPrefetch } from "../../home/use-home-data";
import { database, endpoints } from "../../services/runtime";
import { getCachedProducts } from "../../storage/visit-bundle-cache";
import { refreshProductCatalog } from "../../sync/product-catalog";
import { asCatalogProduct, asCatalogProductFromApi, chooseCatalog, type CatalogView } from "./catalog";

/** Active brands from the encrypted catalog, with today's prefetch as a fallback before the first sync. */
export function useProductCatalog(): {
  products: CatalogView[];
  loading: boolean;
  refresh: () => Promise<void>;
} {
  const { result, isLoading } = useMorningPrefetch();
  const [sqlite, setSqlite] = useState<CatalogView[] | null>(null);
  const [catalogVersion, setCatalogVersion] = useState(0);

  useEffect(() => {
    let live = true;
    database
      .get()
      .then((db) => getCachedProducts(db))
      .then((rows) => {
        if (live) setSqlite(rows.map(asCatalogProduct));
      })
      .catch(() => {
        if (live) setSqlite([]);
      });
    return () => {
      live = false;
    };
  }, [result?.fetchedAt, result?.status, catalogVersion]);

  const products = useMemo(() => {
    const prefetch = (result?.payload?.products ?? []).filter((product) => product.is_active).map(asCatalogProductFromApi);
    return chooseCatalog(sqlite ?? [], prefetch);
  }, [result, sqlite]);

  /** Pull-to-refresh: GET /api/products only (never the route bundle). Offline or failing, the saved catalog stays. */
  const refresh = useCallback(async () => {
    try {
      await refreshProductCatalog({ getDb: () => database.get(), endpoints });
      setCatalogVersion((version) => version + 1);
    } catch {
      // Keep the catalog already on the phone.
    }
  }, []);

  return {
    products,
    loading: sqlite === null && (isLoading || result === null),
    refresh,
  };
}
