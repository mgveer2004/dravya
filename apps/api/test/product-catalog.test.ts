import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { DRAVYA_PRODUCT_CATALOG, LEGACY_DEV_PRODUCT_NAMES, renderMigration0023 } from "../src/db/dravya-product-catalog.ts";
import { createTestDatabase, type TestDatabase } from "./support/pglite.ts";

type Row = Record<string, unknown>;

describe("migration 0023 Dravya product catalog", () => {
  let database: TestDatabase;

  before(async () => {
    database = await createTestDatabase();
  });

  after(async () => {
    await database.close();
  });

  const rows = async <T extends Row>(text: string, params: unknown[] = []) => (await database.pg.query<T>(text, params)).rows;

  it("is the rendered catalog migration and never deletes a product row", () => {
    const sql = readFileSync(new URL("../drizzle/0023_dravya_product_catalog.sql", import.meta.url), "utf8").replaceAll("\r\n", "\n");
    assert.equal(sql, renderMigration0023());
    assert.equal(/DELETE\s+FROM\s+(public\.)?products/i.test(sql), false);
  });

  it("keeps 50 tables, activates the 14 real brands, and deactivates placeholders without dropping their ids", async () => {
    const [tables] = await rows<{ n: number }>(`
      SELECT count(*)::int AS n
      FROM pg_class AS c
      JOIN pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition`);
    assert.equal(tables?.n, 50);

    const catalog = await rows<{
      name: string;
      packaging: string;
      category: string;
      product_code: string;
      dosage_form: string;
      therapy_area: string;
      secondary_therapy_areas: string[];
      composition: string;
      tagline: string;
      highlights: string[];
      indications: string[];
      specialty_pitches: { specialty: string; title: string; points: string[] }[];
      usage_directions: string | null;
      image_url: string | null;
      display_order: number;
      is_active: boolean;
      default_competitors: unknown[];
    }>(
      `SELECT name, packaging, category, product_code, dosage_form, therapy_area, secondary_therapy_areas,
              composition, tagline, highlights, indications, specialty_pitches, usage_directions, image_url,
              display_order, is_active, default_competitors
       FROM public.products
       WHERE product_code IS NOT NULL
       ORDER BY display_order, name`,
    );
    assert.equal(catalog.length, DRAVYA_PRODUCT_CATALOG.length);
    for (const spec of DRAVYA_PRODUCT_CATALOG) {
      const row = catalog.find((item) => item.product_code === spec.productCode);
      assert.ok(row, spec.productCode);
      assert.equal(row.name, spec.name);
      assert.equal(row.packaging, spec.dosageForm);
      assert.equal(row.category, spec.therapyArea);
      assert.equal(row.dosage_form, spec.dosageForm);
      assert.equal(row.therapy_area, spec.therapyArea);
      assert.deepEqual(row.secondary_therapy_areas, [...spec.secondaryTherapyAreas]);
      assert.equal(row.composition, spec.composition);
      assert.equal(row.tagline, spec.tagline);
      assert.deepEqual(row.highlights, [...spec.highlights]);
      assert.deepEqual(row.indications, [...spec.indications]);
      assert.deepEqual(
        row.specialty_pitches,
        spec.specialtyPitches.map((pitch) => ({ specialty: pitch.specialty, title: pitch.title, points: [...pitch.points] })),
      );
      assert.equal(row.usage_directions, spec.usageDirections);
      assert.equal(row.image_url, null);
      assert.equal(row.display_order, spec.displayOrder);
      assert.equal(row.is_active, true);
      assert.deepEqual(row.default_competitors, []);
    }

    const legacyIds: string[] = [];
    for (const name of LEGACY_DEV_PRODUCT_NAMES) {
      const [inserted] = await rows<{ id: string }>(
        "INSERT INTO public.products (name, packaging, is_active) VALUES ($1, 'legacy pack', true) RETURNING id",
        [name],
      );
      assert.ok(inserted);
      legacyIds.push(inserted.id);
    }

    const sql = readFileSync(new URL("../drizzle/0023_dravya_product_catalog.sql", import.meta.url), "utf8");
    for (const [index, statement] of sql.split("--> statement-breakpoint").entries()) {
      if (!statement.trim()) continue;
      try {
        await database.pg.exec(statement);
      } catch (err) {
        assert.fail(`0023 statement #${index} is not re-runnable: ${(err as Error).message}`);
      }
    }

    for (const [index, name] of LEGACY_DEV_PRODUCT_NAMES.entries()) {
      const found = await rows<{ id: string; is_active: boolean }>("SELECT id, is_active FROM public.products WHERE name = $1", [name]);
      assert.equal(found.length, 1, name);
      assert.equal(found[0]?.id, legacyIds[index], `${name} id is kept for historical foreign keys`);
      assert.equal(found[0]?.is_active, false, name);
    }

    const [active] = await rows<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.products WHERE product_code IS NOT NULL AND is_active",
    );
    assert.equal(active?.n, 14);
    const [restrict] = await rows<{ confdeltype: string }>(
      "SELECT confdeltype FROM pg_constraint WHERE conname = 'visit_stock_checks_product_id_products_id_fk'",
    );
    assert.equal(restrict?.confdeltype, "r", "product foreign keys stay ON DELETE RESTRICT");
  });
});
