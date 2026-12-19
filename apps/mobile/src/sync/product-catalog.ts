import type { Product } from "@dravya/shared";
import type { Endpoints } from "../api/endpoints";
import type { SqlDatabase } from "../storage/sql";
import { saveApiProductCatalog } from "../storage/visit-bundle-cache";

const PRODUCT_PAGE_SIZE = 100;
const PRODUCT_MAX_PAGES = 10;

type ProductEndpoints = Pick<Endpoints, "getProductsPage">;

/** Every page of GET /api/products (keyset `nextCursor`), capped so a misbehaving cursor can never loop forever. */
export async function fetchAllProducts(endpoints: ProductEndpoints): Promise<Product[]> {
  const products: Product[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < PRODUCT_MAX_PAGES; page += 1) {
    const res = await endpoints.getProductsPage({ limit: PRODUCT_PAGE_SIZE, cursor });
    products.push(...res.items);
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
  return products;
}

/**
 * Products pull-to-refresh: re-reads only the catalog and writes it to the encrypted `product_catalog` table. Category and
 * competitor presets from the morning bundle stay as they are. Returns the number of active products saved.
 */
export async function refreshProductCatalog(deps: { getDb: () => Promise<SqlDatabase>; endpoints: ProductEndpoints }): Promise<number> {
  const products = await fetchAllProducts(deps.endpoints);
  await saveApiProductCatalog(await deps.getDb(), products);
  return products.filter((product) => product.is_active).length;
}
