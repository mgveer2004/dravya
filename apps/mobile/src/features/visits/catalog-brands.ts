/** Unique competitor brands from the cached catalog, in first-seen order. */
export function catalogBrands(products: readonly { defaultCompetitors: readonly string[] }[]): string[] {
  const seen = new Set<string>();
  const brands: string[] = [];
  for (const product of products) {
    for (const raw of product.defaultCompetitors) {
      const name = raw.trim();
      const key = name.toLocaleLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      brands.push(name);
    }
  }
  return brands;
}
