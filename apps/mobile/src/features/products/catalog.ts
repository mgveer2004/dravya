import type { Product, ProductCatalogItem, ProductSpecialtyPitch } from "@dravya/shared";

/** Offline product the Products tab and the detail screen both render. */
export type CatalogView = {
  id: string;
  name: string;
  category: string;
  defaultCompetitors: readonly string[];
  productCode: string | null;
  dosageForm: string | null;
  therapyArea: string | null;
  secondaryTherapyAreas: readonly string[];
  composition: string | null;
  tagline: string | null;
  highlights: readonly string[];
  indications: readonly string[];
  specialtyPitches: readonly ProductSpecialtyPitch[];
  usageDirections: string | null;
  imageUrl: string | null;
  displayOrder: number;
};

export const THERAPY_FILTERS = ["All", "Respiratory", "Pediatrics", "Gynaecology", "Gastro"] as const;
export type TherapyFilter = (typeof THERAPY_FILTERS)[number];

export const PRODUCTS_TITLE = "Products";

export const QUALITY_FOOTER = "Manufactured by ISO 9001:2015 & government-approved quality facilities";

export type DosageKind = "respules" | "tablets" | "syrup" | "drops" | "vials" | "suspension" | "other";
export type HighlightTone = "emerald" | "gold" | "neutral";

const STANDOUT_HIGHLIGHTS = ["Sugar Free", "Once Daily", "Preservative-Free", "2 Billion Spores"] as const;

function textOrNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function asCatalogProduct(product: ProductCatalogItem): CatalogView {
  return {
    id: product.id,
    name: product.name,
    category: product.category,
    defaultCompetitors: product.defaultCompetitors,
    productCode: textOrNull(product.productCode),
    dosageForm: textOrNull(product.dosageForm),
    therapyArea: textOrNull(product.therapyArea),
    secondaryTherapyAreas: product.secondaryTherapyAreas ?? [],
    composition: textOrNull(product.composition),
    tagline: textOrNull(product.tagline),
    highlights: product.highlights ?? [],
    indications: product.indications ?? [],
    specialtyPitches: product.specialtyPitches ?? [],
    usageDirections: textOrNull(product.usageDirections),
    imageUrl: textOrNull(product.imageUrl),
    displayOrder: product.displayOrder ?? 100,
  };
}

export function asCatalogProductFromApi(product: Product): CatalogView {
  return asCatalogProduct({
    id: product.id,
    name: product.name,
    category: textOrNull(product.therapy_area) ?? "General",
    defaultCompetitors: [],
    productCode: product.product_code,
    dosageForm: product.dosage_form,
    therapyArea: product.therapy_area,
    secondaryTherapyAreas: product.secondary_therapy_areas,
    composition: product.composition,
    tagline: product.tagline,
    highlights: product.highlights,
    indications: product.indications,
    specialtyPitches: product.specialty_pitches,
    usageDirections: product.usage_directions,
    imageUrl: product.image_url,
    displayOrder: product.display_order,
  });
}

export function sortCatalog(products: readonly CatalogView[]): CatalogView[] {
  return [...products].sort(
    (a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
}

function hasClinicalDetail(products: readonly CatalogView[]): boolean {
  return products.some((product) => product.productCode !== null || product.composition !== null || product.dosageForm !== null);
}

/** Prefer a clinical SQLite catalog. Fall back to the prefetch list when the phone only has the older shape. */
export function chooseCatalog(sqlite: readonly CatalogView[], prefetch: readonly CatalogView[]): CatalogView[] {
  const local = sortCatalog(sqlite);
  const remote = sortCatalog(prefetch);
  if (hasClinicalDetail(remote) && !hasClinicalDetail(local)) return remote;
  if (local.length > 0) return local;
  return remote;
}

export function activeBrandLabel(count: number): string {
  const noun = count === 1 ? "Brand" : "Brands";
  return `${count} Active ${noun} · Offline Ready`;
}

export function dosageKind(form: string | null): DosageKind {
  const value = (form ?? "").toLocaleLowerCase();
  if (value.includes("respule")) return "respules";
  if (value.includes("tablet")) return "tablets";
  if (value.includes("drop")) return "drops";
  if (value.includes("vial")) return "vials";
  if (value.includes("suspension")) return "suspension";
  if (value.includes("syrup")) return "syrup";
  return "other";
}

export function highlightTone(label: string): HighlightTone {
  if (label === "Sugar Free") return "emerald";
  if (label === "Once Daily" || label === "Preservative-Free" || label === "2 Billion Spores") return "gold";
  return "neutral";
}

export function standoutHighlight(highlights: readonly string[]): string | null {
  for (const label of STANDOUT_HIGHLIGHTS) {
    if (highlights.includes(label)) return label;
  }
  return highlights[0] ?? null;
}

export function usageSteps(text: string): string[] {
  const parts = text
    .split(/\s+(?=\d+\.\s)/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length > 0 ? parts : [text.trim()];
}

function searchHaystack(product: CatalogView): string {
  return [
    product.name,
    product.productCode,
    product.composition,
    product.therapyArea,
    ...product.secondaryTherapyAreas,
    ...product.highlights,
    ...product.indications,
  ]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ")
    .toLocaleLowerCase();
}

export function matchesQuery(product: CatalogView, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return searchHaystack(product).includes(needle);
}

export function matchesTherapy(product: CatalogView, therapy: TherapyFilter): boolean {
  if (therapy === "All") return true;
  return product.therapyArea === therapy || product.secondaryTherapyAreas.includes(therapy);
}

export function filterCatalog(products: readonly CatalogView[], query: string, therapy: TherapyFilter): CatalogView[] {
  return sortCatalog(products.filter((product) => matchesQuery(product, query) && matchesTherapy(product, therapy)));
}

export function therapyCounts(products: readonly CatalogView[], query: string): Record<TherapyFilter, number> {
  const searched = products.filter((product) => matchesQuery(product, query));
  return {
    All: searched.length,
    Respiratory: searched.filter((product) => matchesTherapy(product, "Respiratory")).length,
    Pediatrics: searched.filter((product) => matchesTherapy(product, "Pediatrics")).length,
    Gynaecology: searched.filter((product) => matchesTherapy(product, "Gynaecology")).length,
    Gastro: searched.filter((product) => matchesTherapy(product, "Gastro")).length,
  };
}

/** Name for a visit that still points at a brand no longer in the active catalog. Never throws. */
export function catalogProductName(products: readonly { id: string; name: string }[], productId: string): string {
  return products.find((product) => product.id === productId)?.name ?? "Product";
}
