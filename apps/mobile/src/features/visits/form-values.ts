import { POB_AMOUNT_INR_MAX, SHELF_STOCK_STATUSES, type ShelfStock, type ShelfStockStatus } from "@dravya/shared";

/** One shelf row while the MR is still choosing a status. `qty` is the optional numeric text. */
export type ShelfDraft = {
  productId: string;
  status: ShelfStockStatus | null;
  qty: string;
};

const SHELF_STATUS = new Set<string>(SHELF_STOCK_STATUSES);

export function isShelfStatus(value: unknown): value is ShelfStockStatus {
  return typeof value === "string" && SHELF_STATUS.has(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function uniqueStrings(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const rows: string[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      rows.push(id);
    }
  }
  return rows;
}

export function parseShelfDrafts(value: unknown): ShelfDraft[] {
  if (!Array.isArray(value)) return [];
  const rows: ShelfDraft[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.productId !== "string" || seen.has(item.productId)) continue;
    seen.add(item.productId);
    const qty = typeof item.qty === "string" ? item.qty.replace(/[^\d]/g, "").slice(0, 5) : "";
    rows.push({ productId: item.productId, status: isShelfStatus(item.status) ? item.status : null, qty });
  }
  return rows;
}

/** Blank quantity is omitted. Anything else must be a whole number from 0 to 10,000. */
export function shelfUnits(qty: string): number | null | "invalid" {
  const trimmed = qty.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return "invalid";
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value > 10_000) return "invalid";
  return value;
}

export function readShelf(rows: readonly ShelfDraft[]): { ok: true; rows: ShelfStock[] } | { ok: false; message: string } {
  const payload: ShelfStock[] = [];
  for (const row of rows) {
    if (!row.status) return { ok: false, message: "Choose In Stock, Low, Out, or Never for each product." };
    const units = shelfUnits(row.qty);
    if (units === "invalid") return { ok: false, message: "Quantity must be a whole number from 0 to 10,000." };
    payload.push({ productId: row.productId, status: row.status, ...(units === null ? {} : { shelfUnits: units }) });
  }
  return { ok: true, rows: payload };
}

/** Blank is "no amount". A typed value must be a positive rupee amount inside the shared cap. */
export function parseRupees(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return "invalid";
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0 || value > POB_AMOUNT_INR_MAX) return "invalid";
  return value;
}

export function cleanAmount(value: unknown): string {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[^\d.]/g, "");
  const [whole, fraction] = cleaned.split(".");
  const head = (whole ?? "").slice(0, 9);
  if (fraction === undefined) return head;
  return `${head}.${fraction.slice(0, 2)}`;
}
