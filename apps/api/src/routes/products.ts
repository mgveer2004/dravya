import {
  CreateProductRequestSchema,
  ListProductsQuerySchema,
  ProductParamsSchema,
  UpdateProductRequestSchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { readDisplayOrder, readSpecialtyPitches, readStringList } from "./product-fields.ts";
import { likeContains, toPage, translateDbError, uuidCursor } from "./territory-common.ts";

export type ProductDeps = { sessions: Sessions };

const CEO_ONLY: readonly Role[] = ["CEO"];

const PRODUCT_COLUMNS = `p.id, p.name, p.packaging, p.is_active, p.created_at, p.updated_at,
  p.product_code, p.dosage_form, p.therapy_area, p.secondary_therapy_areas,
  p.composition, p.tagline, p.highlights, p.indications, p.specialty_pitches,
  p.usage_directions, p.image_url, p.display_order`;

type ProductRow = {
  id: string;
  name: string;
  packaging: string;
  is_active: boolean;
  created_at: Date | string;
  updated_at: Date | string;
  product_code: string | null;
  dosage_form: string | null;
  therapy_area: string | null;
  secondary_therapy_areas: unknown;
  composition: string | null;
  tagline: string | null;
  highlights: unknown;
  indications: unknown;
  specialty_pitches: unknown;
  usage_directions: string | null;
  image_url: string | null;
  display_order: number | string;
};

/** Explicit catalog projection. Scoring and competitor presets stay off this list. */
function presentProduct(row: ProductRow) {
  return {
    id: row.id,
    name: row.name,
    packaging: row.packaging,
    is_active: row.is_active,
    created_at: row.created_at,
    updated_at: row.updated_at,
    product_code: row.product_code,
    dosage_form: row.dosage_form,
    therapy_area: row.therapy_area,
    secondary_therapy_areas: readStringList(row.secondary_therapy_areas),
    composition: row.composition,
    tagline: row.tagline,
    highlights: readStringList(row.highlights),
    indications: readStringList(row.indications),
    specialty_pitches: readSpecialtyPitches(row.specialty_pitches),
    usage_directions: row.usage_directions,
    image_url: row.image_url,
    display_order: readDisplayOrder(row.display_order),
  };
}

const DB_ERRORS: Readonly<Record<string, HttpError>> = {
  products_name_packaging_key: new HttpError(409, "PRODUCT_ALREADY_EXISTS"),
};

/**
 * Shelf Stock product catalog (drizzle/0011). Every signed-in role reads the ACTIVE catalog through its own RLS
 * session (the MR prefetches it for offline Section B); only the CEO writes it, and only through the actor-verified
 * app_admin transaction (app_request holds no INSERT / UPDATE on products).
 */
export function productRoutes(deps: ProductDeps): RouteSpec[] {
  const { sessions } = deps;

  const listProducts: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const query = parseInput(ListProductsQuerySchema, req.query);
    const includeInactive = query.includeInactive === "true";
    if (includeInactive && actor.role !== "CEO") throw new HttpError(403, "FORBIDDEN");
    const cursor = uuidCursor(query.cursor);
    const search = query.search ? likeContains(query.search) : null;

    const page = await sessions.withSession(actor.userId, actor.role, async (client) => {
      const { rows } = await client.query<ProductRow>(
        `SELECT ${PRODUCT_COLUMNS}
         FROM public.products AS p
         WHERE ($1::boolean OR p.is_active)
           AND ($2::text IS NULL OR p.name ILIKE $2::text OR p.packaging ILIKE $2::text
                OR p.product_code ILIKE $2::text OR p.composition ILIKE $2::text)
           AND ($3::uuid IS NULL OR (p.display_order, p.name, p.packaging, p.id) >
                (SELECT x.display_order, x.name, x.packaging, x.id FROM public.products AS x WHERE x.id = $3::uuid))
         ORDER BY p.display_order, p.name, p.packaging, p.id
         LIMIT $4`,
        [includeInactive, search, cursor, query.limit + 1],
      );
      return toPage(rows.map(presentProduct), query.limit);
    });
    res.status(200).json({ items: page.items, nextCursor: page.next_cursor });
  };

  const createProduct: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(CreateProductRequestSchema, req.body);
    try {
      const product = await sessions.withActorAdminSession(actor, async (client) => {
        const { rows } = await client.query<ProductRow>(
          `INSERT INTO public.products AS p (name, packaging) VALUES ($1, $2) RETURNING ${PRODUCT_COLUMNS}`,
          [body.name, body.packaging],
        );
        return presentProduct(rows[0]!);
      });
      res.status(201).json({ product });
    } catch (err) {
      throw translateDbError(err, DB_ERRORS);
    }
  };

  const updateProduct: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(ProductParamsSchema, req.params);
    const body = parseInput(UpdateProductRequestSchema, req.body);
    try {
      const product = await sessions.withActorAdminSession(actor, async (client) => {
        // Explicit allow-list: only these three columns can ever change.
        const { rows } = await client.query<ProductRow>(
          `UPDATE public.products AS p
           SET name = COALESCE($2::text, p.name), packaging = COALESCE($3::text, p.packaging),
               is_active = COALESCE($4::boolean, p.is_active), updated_at = now()
           WHERE p.id = $1
           RETURNING ${PRODUCT_COLUMNS}`,
          [id, body.name ?? null, body.packaging ?? null, body.is_active ?? null],
        );
        return rows[0] ? presentProduct(rows[0]) : undefined;
      });
      if (!product) throw new HttpError(404, "PRODUCT_NOT_FOUND");
      res.status(200).json({ product });
    } catch (err) {
      throw translateDbError(err, DB_ERRORS);
    }
  };

  return [
    { method: "get", path: "/api/products", access: { kind: "protected", roles: ALL_ROLES }, handlers: [listProducts] },
    { method: "post", path: "/api/products", access: { kind: "protected", roles: CEO_ONLY }, handlers: [createProduct] },
    { method: "patch", path: "/api/products/:id", access: { kind: "protected", roles: CEO_ONLY }, handlers: [updateProduct] },
  ];
}
