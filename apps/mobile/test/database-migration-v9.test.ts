import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getUserVersion, MIGRATIONS, runMigrations } from "../src/storage/database";
import { createTempSqliteDriver } from "./support/fakes";

const PRODUCT_ID = "00000000-0000-4000-8000-000000000901";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

describe("SQLCipher migration v9 (product catalog clinical columns)", () => {
  it("adds catalog columns to a v8 database and keeps the existing product", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("v8.db");
    for (let index = 0; index < 8; index += 1) await db.execAsync(MIGRATIONS[index] ?? "");
    await db.execAsync("PRAGMA user_version = 8");
    await db.runAsync(
      `INSERT INTO product_catalog (id, name, category, default_competitors_json, is_active) VALUES (?, 'Cough Syrup', 'Respiratory', '[]', 1)`,
      [PRODUCT_ID],
    );

    assert.equal(await runMigrations(db), 9);
    assert.equal(await getUserVersion(db), 9);

    const columns = await db.getAllAsync<{ name: string }>("SELECT name FROM pragma_table_info('product_catalog')", []);
    const names = columns.map((column) => column.name);
    for (const column of [
      "product_code",
      "dosage_form",
      "therapy_area",
      "secondary_therapy_areas",
      "composition",
      "tagline",
      "highlights",
      "indications",
      "specialty_pitches",
      "usage_directions",
      "image_url",
      "display_order",
    ]) {
      assert.ok(names.includes(column), column);
    }

    const row = await db.getFirstAsync<{ name: string; display_order: number; highlights: string; image_url: string | null }>(
      "SELECT name, display_order, highlights, image_url FROM product_catalog WHERE id = ?",
      [PRODUCT_ID],
    );
    assert.equal(row?.name, "Cough Syrup");
    assert.equal(row?.display_order, 100);
    assert.equal(row?.highlights, "[]");
    assert.equal(row?.image_url, null);
  });
});
