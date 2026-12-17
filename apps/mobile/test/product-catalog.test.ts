import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { CatalogView } from "../src/features/products/catalog";
import {
  PRODUCTS_TITLE,
  QUALITY_FOOTER,
  activeBrandLabel,
  catalogProductName,
  chooseCatalog,
  dosageKind,
  filterCatalog,
  highlightTone,
  standoutHighlight,
  therapyCounts,
  usageSteps,
} from "../src/features/products/catalog";

const root = fileURLToPath(new URL("../src", import.meta.url));

function brand(overrides: Partial<CatalogView> & Pick<CatalogView, "id" | "name">): CatalogView {
  return {
    category: "General",
    defaultCompetitors: [],
    productCode: null,
    dosageForm: null,
    therapyArea: null,
    secondaryTherapyAreas: [],
    composition: null,
    tagline: null,
    highlights: [],
    indications: [],
    specialtyPitches: [],
    usageDirections: null,
    imageUrl: null,
    displayOrder: 100,
    ...overrides,
  };
}

const pneumaFor = brand({
  id: "00000000-0000-4000-8000-0000000000b0",
  name: "PneumaFor",
  productCode: "PFOR",
  dosageForm: "Respules",
  therapyArea: "Respiratory",
  composition: "Formoterol 20 mcg + Budesonide 0.5 mg",
  highlights: ["Synergistic Therapy"],
  indications: ["Delivers faster relief and comfort for Asthma and COPD patients."],
  displayOrder: 1,
});

const pneumaBud = brand({
  id: "00000000-0000-4000-8000-0000000000b1",
  name: "PneumaBud",
  productCode: "PBUD",
  dosageForm: "Respules",
  therapyArea: "Respiratory",
  secondaryTherapyAreas: ["Pediatrics"],
  composition: "Budesonide 0.5 mg",
  highlights: ["Minimal Systemic Absorption"],
  indications: ["Indicated for the treatment of Croup in infants and children (12 months to 8 years)."],
  displayOrder: 2,
});

const dramont = brand({
  id: "00000000-0000-4000-8000-0000000000b5",
  name: "Dramont-LC",
  productCode: "DMNT",
  dosageForm: "Tablets",
  therapyArea: "Respiratory",
  composition: "Montelukast 10 mg + Levocetirizine 5 mg",
  highlights: ["Anti-Allergic"],
  displayOrder: 7,
});

const drax = brand({
  id: "00000000-0000-4000-8000-0000000000b2",
  name: "DRAX-LS",
  productCode: "DRLS",
  dosageForm: "Syrup",
  therapyArea: "Respiratory",
  composition: "Levosalbutamol 1 mg + Ambroxol 30 mg + Guaifenesin 50 mg",
  highlights: ["Sugar Free", "Triple Action"],
  indications: ["Treats productive cough associated with bronchospasm in bronchitis, bronchial asthma, and COPD."],
  displayOrder: 9,
});

const drofol = brand({
  id: "00000000-0000-4000-8000-0000000000b3",
  name: "DROFOL B12",
  productCode: "DROFOL",
  dosageForm: "Tablets",
  therapyArea: "Gynaecology",
  highlights: ["Once Daily", "Active Form"],
  composition: "Calcium L-5-Methyltetrahydrofolate 1 mg (1000 mcg) + Mecobalamin 1500 mcg + Pyridoxal 5-Phosphate 0.5 mg (500 mcg)",
  indications: ["Delivers active-form folate, B12, and B6 for superior absorption and bioavailability."],
  specialtyPitches: [
    {
      specialty: "Gynaecology",
      title: "First-Trimester Pregnancy Care",
      points: ["Supports maternal health and fetal development during the crucial first trimester."],
    },
    {
      specialty: "Physician",
      title: "Metabolic & Nerve Health",
      points: ["Regular once-daily intake corrects vital nutrient deficiencies and improves metabolic health."],
    },
  ],
  usageDirections: "One tablet once daily, or as directed by the physician.",
  displayOrder: 12,
});

const exa = brand({
  id: "00000000-0000-4000-8000-0000000000b4",
  name: "ExaPro",
  productCode: "EXAP",
  dosageForm: "5 ml Suspension",
  therapyArea: "Gastro",
  secondaryTherapyAreas: ["Gynaecology"],
  composition: "Bacillus Clausii 2 Billion Spores / 5 ml Oral Suspension",
  highlights: ["2 Billion Spores", "Poly-Antibiotic Resistant"],
  indications: ["Helps maintain gut barrier integrity and balanced flora."],
  specialtyPitches: [
    { specialty: "Gastro & General", title: "Gut Immunity & Digestive Care", points: ["Prevents antibiotic-associated diarrhea."] },
    { specialty: "Gynaecology", title: "Women's Flora & IVF Support", points: ["Probiotic support for recurrent vaginitis."] },
  ],
  usageDirections: "1. Break away one 5 ml mini-bottle from the strip.  2. Shake well before use.  3. Twist cap to open.  4. Squeeze directly to drink.",
  displayOrder: 14,
});

const catalog = [exa, pneumaBud, drofol, drax, pneumaFor, dramont];

describe("products catalog search and therapy filters", () => {
  it("searches brand, salt, code, highlight, and indication offline", () => {
    assert.deepEqual(filterCatalog(catalog, "Sugar Free", "All").map((product) => product.name), ["DRAX-LS"]);
    assert.deepEqual(filterCatalog(catalog, "croup", "All").map((product) => product.name), ["PneumaBud"]);
    assert.deepEqual(filterCatalog(catalog, "pfor", "All").map((product) => product.name), ["PneumaFor"]);
    assert.deepEqual(filterCatalog(catalog, "EXAP", "All").map((product) => product.name), ["ExaPro"]);
    assert.deepEqual(filterCatalog(catalog, "Montelukast", "All").map((product) => product.name), ["Dramont-LC"]);
    assert.deepEqual(filterCatalog(catalog, "Budesonide", "All").map((product) => product.name), ["PneumaFor", "PneumaBud"]);
    assert.deepEqual(filterCatalog(catalog, "COPD", "All").map((product) => product.name), ["PneumaFor", "DRAX-LS"]);
    assert.equal(standoutHighlight(drax.highlights), "Sugar Free");
    assert.equal(highlightTone("Sugar Free"), "emerald");
    assert.equal(standoutHighlight(drofol.highlights), "Once Daily");
    assert.equal(highlightTone("Once Daily"), "gold");
    assert.equal(activeBrandLabel(14), "14 Active Brands · Offline Ready");
    assert.equal(activeBrandLabel(1), "1 Active Brand · Offline Ready");
    assert.equal(QUALITY_FOOTER.includes("ISO 9001:2015"), true);
  });

  it("counts a cross-specialty brand in both therapy chips", () => {
    assert.deepEqual(filterCatalog(catalog, "", "Gastro").map((product) => product.name), ["ExaPro"]);
    assert.deepEqual(
      filterCatalog(catalog, "", "Gynaecology").map((product) => product.name),
      ["DROFOL B12", "ExaPro"],
    );
    assert.deepEqual(filterCatalog(catalog, "", "Pediatrics").map((product) => product.name), ["PneumaBud"]);
    assert.deepEqual(filterCatalog(catalog, "", "Respiratory").map((product) => product.productCode), ["PFOR", "PBUD", "DMNT", "DRLS"]);
    const counts = therapyCounts(catalog, "");
    assert.equal(counts.All, 6);
    assert.equal(counts.Gynaecology, 2);
    assert.equal(counts.Gastro, 1);
    assert.equal(counts.Respiratory, 4);
    assert.equal(counts.Pediatrics, 1);
    assert.deepEqual(filterCatalog(catalog, "flora", "Gynaecology").map((product) => product.name), ["ExaPro"]);
    assert.deepEqual(filterCatalog(catalog, "flora", "Respiratory"), []);
  });

  it("opens a detail model with composition, pitches, and usage, and survives a missing product id", () => {
    const detail = filterCatalog(catalog, "EXAP", "All")[0];
    assert.ok(detail);
    assert.equal(detail.composition?.includes("Bacillus Clausii"), true);
    assert.equal(detail.indications.length, 1);
    assert.equal(detail.specialtyPitches.length, 2);
    assert.equal(detail.specialtyPitches[0]?.title, "Gut Immunity & Digestive Care");
    assert.equal(detail.specialtyPitches[1]?.specialty, "Gynaecology");
    assert.deepEqual(usageSteps(detail.usageDirections ?? ""), [
      "1. Break away one 5 ml mini-bottle from the strip.",
      "2. Shake well before use.",
      "3. Twist cap to open.",
      "4. Squeeze directly to drink.",
    ]);
    assert.equal(usageSteps(drofol.usageDirections ?? "").length, 1);
    assert.equal(dosageKind("4 ml Vials"), "vials");
    assert.equal(dosageKind("Respules"), "respules");
    assert.equal(dosageKind("Tablets"), "tablets");
    assert.equal(dosageKind("Syrup"), "syrup");
    assert.equal(dosageKind("Drops"), "drops");
    assert.equal(dosageKind("5 ml Suspension"), "suspension");
    assert.equal(catalogProductName(catalog, "missing"), "Product");
    assert.equal(catalogProductName(catalog, exa.id), "ExaPro");

    const rich = chooseCatalog([], [exa]);
    assert.equal(rich[0]?.productCode, "EXAP");
    const local = chooseCatalog([pneumaBud], [exa]);
    assert.deepEqual(local.map((product) => product.productCode), ["PBUD"]);
    const stale = chooseCatalog([brand({ id: pneumaBud.id, name: "Old" })], [exa]);
    assert.equal(stale[0]?.productCode, "EXAP");
  });

  it("keeps the Products screens read-only", () => {
    const list = readFileSync(`${root}/features/products/products-screen.tsx`, "utf8");
    const detail = readFileSync(`${root}/features/products/product-detail-screen.tsx`, "utf8");
    const visual = readFileSync(`${root}/features/products/product-visual.tsx`, "utf8");
    const route = readFileSync(`${root}/app/(mr)/product/[id].tsx`, "utf8");
    const forbidden = /Add POB|Upload|Visual Aid|ImagePicker|launchCamera/i;
    assert.equal(forbidden.test(list), false);
    assert.equal(forbidden.test(detail), false);
    assert.equal(list.includes("Clear filters"), true);
    assert.equal(list.includes("/(mr)/product/"), true);
    assert.equal(detail.includes("Composition"), true);
    assert.equal(detail.includes("Indications"), true);
    assert.equal(detail.includes("Direction for Use"), true);
    assert.equal(detail.includes("specialtyPitches"), true);
    assert.equal(visual.includes('resizeMode="contain"'), true);
    assert.equal(route.includes("ProductDetailScreen"), true);
  });

  it("pins the Products title beside the active brand count, above the scrolling list", () => {
    const header = readFileSync(`${root}/features/products/products-header.tsx`, "utf8");
    const list = readFileSync(`${root}/features/products/products-screen.tsx`, "utf8");
    assert.equal(PRODUCTS_TITLE, "Products");
    const titleRow = header.slice(header.indexOf("styles.titleRow"), header.indexOf("styles.search}"));
    assert.equal(titleRow.includes("{PRODUCTS_TITLE}"), true);
    assert.equal(titleRow.includes('accessibilityRole="header"'), true);
    assert.equal(titleRow.includes("activeBrandLabel(productCount)"), true);
    // The header renders before (outside) the FlatList, so scrolling or focusing search never moves it off-screen.
    assert.ok(list.indexOf("<ProductsHeader") >= 0 && list.indexOf("<ProductsHeader") < list.indexOf("<FlatList"));
    assert.equal(list.includes("PageScreen"), false);
    assert.equal(list.includes('edges={["top", "left", "right"]}'), true);
  });
});
