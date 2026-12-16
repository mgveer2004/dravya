import { useEffect, useMemo, useState } from "react";
import { useMorningPrefetch } from "../../home/use-home-data";
import { database } from "../../services/runtime";
import { getCachedProducts } from "../../storage/visit-bundle-cache";
import { asCatalogProduct, asCatalogProductFromApi, chooseCatalog, type CatalogView } from "./catalog";

/** Active brands from the encrypted catalog, with today's prefetch as a fallback before the first sync. */
export function useProductCatalog(): {
  products: CatalogView[];
  loading: boolean;
  refresh: () => Promise<void>;
} {
  const { result, isLoading, refresh } = useMorningPrefetch();
  const [sqlite, setSqlite] = useState<CatalogView[] | null>(null);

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
  }, [result?.fetchedAt, result?.status]);

  const products = useMemo(() => {
    const prefetch = (result?.payload?.products ?? []).filter((product) => product.is_active).map(asCatalogProductFromApi);
    return chooseCatalog(sqlite ?? [], prefetch);
  }, [result, sqlite]);

  return {
    products,
    loading: sqlite === null && (isLoading || result === null),
    refresh: async () => {
      await refresh();
    },
  };
}
