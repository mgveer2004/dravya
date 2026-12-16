import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Product } from "@dravya/shared";
import type { MorningBundleResponse } from "../src/api/morning-bundle";
import { runMigrations } from "../src/storage/database";
import { getCachedProducts, saveApiProductCatalog, saveVisitBundle } from "../src/storage/visit-bundle-cache";
import { catalogProductName } from "../src/features/products/catalog";
import { createTempSqliteDriver } from "./support/fakes";

const EXA = "00000000-0000-4000-8000-0000000000e1";
const OTHER = "00000000-0000-4000-8000-0000000000e2";

const exaBundle = {
  id: EXA,
  name: "ExaPro",
  category: "Gastro",
  defaultCompetitors: ["Other flora"],
  productCode: "EXAP",
  dosageForm: "5 ml Suspension",
  therapyArea: "Gastro",
  secondaryTherapyAreas: ["Gynaecology"],
  composition: "Bacillus Clausii 2 Billion Spores / 5 ml Oral Suspension",
  tagline: "2 Billion poly-antibiotic resistant spores for healthy gut & flora balance.",
  highlights: ["2 Billion Spores", "Poly-Antibiotic Resistant"],
  indications: ["Helps maintain gut barrier integrity and balanced flora.", "Prevents antibiotic-associated diarrhea and gut flora imbalance."],
  specialtyPitches: [
    {
      specialty: "Gastro & General",
      title: "Gut Immunity & Digestive Care",
      points: ["Prevents antibiotic-associated diarrhea."],
    },
    {
      specialty: "Gynaecology",
      title: "Women's Flora & IVF Support",
      points: ["Probiotic support for recurrent vaginitis, urinary tract infections, and pelvic inflammatory disease (PID)."],
    },
  ],
  usageDirections: "1. Break away one 5 ml mini-bottle from the strip.  2. Shake well before use.  3. Twist cap to open.  4. Squeeze directly to drink.",
  imageUrl: "https://cdn.example/exapro.png",
  displayOrder: 14,
};

const bundle = (products: MorningBundleResponse["products"]): MorningBundleResponse => ({
  products,
  launchSurveys: [],
  doctors: {},
});

const apiExa = {
  id: EXA,
  name: "ExaPro",
  packaging: "5 ml Suspension",
  is_active: true,
  created_at: "2026-12-16T00:00:00.000Z",
  updated_at: "2026-12-16T00:00:00.000Z",
  product_code: "EXAP",
  dosage_form: "5 ml Suspension",
  therapy_area: "Gastro",
  secondary_therapy_areas: ["Gynaecology"],
  composition: "Bacillus Clausii 2 Billion Spores / 5 ml Oral Suspension",
  tagline: exaBundle.tagline,
  highlights: exaBundle.highlights,
  indications: exaBundle.indications,
  specialty_pitches: exaBundle.specialtyPitches,
  usage_directions: exaBundle.usageDirections,
  image_url: exaBundle.imageUrl,
  display_order: 14,
} satisfies Product;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function openDb() {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  const db = await temp.driver.open("catalog.db");
  await runMigrations(db);
  return db;
}

describe("offline product catalog", () => {
  it("stores every clinical field and keeps a retired brand row for older visits", async () => {
    const db = await openDb();
    await saveVisitBundle(db, bundle([exaBundle]));
    const [saved] = await getCachedProducts(db);
    assert.ok(saved);
    assert.equal(saved.productCode, "EXAP");
    assert.equal(saved.dosageForm, "5 ml Suspension");
    assert.equal(saved.therapyArea, "Gastro");
    assert.deepEqual(saved.secondaryTherapyAreas, ["Gynaecology"]);
    assert.equal(saved.composition, exaBundle.composition);
    assert.equal(saved.tagline, exaBundle.tagline);
    assert.deepEqual(saved.highlights, exaBundle.highlights);
    assert.deepEqual(saved.indications, exaBundle.indications);
    assert.equal(saved.specialtyPitches?.length, 2);
    assert.equal(saved.specialtyPitches?.[1]?.specialty, "Gynaecology");
    assert.equal(saved.specialtyPitches?.[1]?.points[0]?.includes("PID"), true);
    assert.equal(saved.usageDirections, exaBundle.usageDirections);
    assert.equal(saved.imageUrl, exaBundle.imageUrl);
    assert.equal(saved.displayOrder, 14);
    assert.deepEqual(saved.defaultCompetitors, ["Other flora"]);

    await saveVisitBundle(db, bundle([{ id: OTHER, name: "PneumaFor", category: "Respiratory", defaultCompetitors: [], displayOrder: 1 }]));
    assert.deepEqual((await getCachedProducts(db)).map((product) => product.id), [OTHER]);
    const retired = await db.getFirstAsync<{ name: string; is_active: number }>(
      "SELECT name, is_active FROM product_catalog WHERE id = ?",
      [EXA],
    );
    assert.equal(retired?.name, "ExaPro");
    assert.equal(retired?.is_active, 0);
    assert.equal(catalogProductName(await getCachedProducts(db), EXA), "Product");
  });

  it("refreshes clinical copy from the products API without clearing an existing category", async () => {
    const db = await openDb();
    await saveVisitBundle(db, bundle([{ ...exaBundle, category: "Analgesics", defaultCompetitors: ["Kept"] }]));
    await saveApiProductCatalog(db, [{ ...apiExa, composition: "Bacillus Clausii 2 Billion Spores / 5 ml Oral Suspension" }]);
    const [saved] = await getCachedProducts(db);
    assert.equal(saved?.category, "Analgesics");
    assert.deepEqual(saved?.defaultCompetitors, ["Kept"]);
    assert.equal(saved?.composition?.includes("Bacillus Clausii"), true);
    assert.equal(saved?.imageUrl, exaBundle.imageUrl);
    assert.equal(saved?.therapyArea, "Gastro");
  });
});
