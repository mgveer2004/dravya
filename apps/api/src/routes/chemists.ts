import {
  ChangeEntityStatusRequestSchema,
  CreateChemistRequestSchema,
  IdParamsSchema,
  ListChemistsQuerySchema,
  ResubmitPinRequestSchema,
  UpdateActiveChemistRequestSchema,
  UpdatePendingChemistRequestSchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import {
  buildUpdate,
  microAreaInScope,
  pick,
  SUBMITTER_SELECT,
  submitterOf,
  TERRITORY_SELECT,
  territoryJoins,
  territoryOf,
  writeApprovalLog,
  type SubmitterRow,
  type TerritoryRow,
} from "./entity-common.ts";
import { likeContains, toPage, translateDbError } from "./territory-common.ts";

export type ChemistDeps = { sessions: Sessions };

const SUBMITTERS: readonly Role[] = ["MR", "ASM"];
const ASM_ONLY: readonly Role[] = ["ASM"];
const MR_ONLY: readonly Role[] = ["MR"];
const STATUS_CHANGERS: readonly Role[] = ["ASM", "CEO"];

const PENDING_FIELDS = [
  "name", "owner_name", "linked_doctor_id", "phone", "email", "timings", "address", "drug_license_number",
  "customer_status",
] as const;
const ACTIVE_FIELDS = PENDING_FIELDS.filter((field) => field !== "name");

const DB_ERRORS = {
  // "MedPlus" in two Micro-Areas is fine (chain pharmacies); twice in one is not.
  chemists_micro_area_name_key: new HttpError(409, "DUPLICATE_CHEMIST_IN_MICRO_AREA"),
  chemists_drug_license_key: new HttpError(409, "DUPLICATE_DRUG_LICENSE"),
};

type ChemistRow = TerritoryRow &
  SubmitterRow & {
    id: string;
    code: string | null;
    name: string;
    owner_name: string | null;
    phone: string | null;
    email: string | null;
    timings: string | null;
    address: string | null;
    drug_license_number: string | null;
    linked_doctor_id: string | null;
    linked_doctor_code: string | null;
    linked_doctor_name: string | null;
    latitude: number;
    longitude: number;
    pin_accuracy_meters: number;
    status: string;
    submitted_by_role: string;
    rejection_reason: string | null;
    total_visit_count: number;
    customer_status: string;
    converted_to_existing_at: Date | string | null;
    approved_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  };

const CHEMIST_SELECT = `
  SELECT c2.id, c2.code, c2.name, c2.owner_name, c2.phone, c2.email, c2.timings, c2.address,
         c2.drug_license_number, c2.linked_doctor_id, ld.code AS linked_doctor_code, ld.full_name AS linked_doctor_name,
         c2.latitude, c2.longitude, c2.pin_accuracy_meters, c2.status::text AS status,
         c2.submitted_by_role::text AS submitted_by_role, c2.rejection_reason, c2.total_visit_count,
         c2.customer_status, c2.converted_to_existing_at, c2.approved_at, c2.created_at, c2.updated_at, c2.micro_area_id,
         ${SUBMITTER_SELECT},
         ${TERRITORY_SELECT}
  FROM public.chemists AS c2
  LEFT JOIN public.users AS cb ON cb.id = c2.created_by
  LEFT JOIN public.doctors AS ld ON ld.id = c2.linked_doctor_id
  ${territoryJoins("c2.micro_area_id")}`;

export const toChemistDto = (row: ChemistRow) => ({
  id: row.id,
  code: row.code,
  name: row.name,
  owner_name: row.owner_name,
  phone: row.phone,
  email: row.email,
  timings: row.timings,
  address: row.address,
  drug_license_number: row.drug_license_number,
  linked_doctor: row.linked_doctor_id
    ? { id: row.linked_doctor_id, code: row.linked_doctor_code, full_name: row.linked_doctor_name }
    : null,
  latitude: row.latitude,
  longitude: row.longitude,
  pin_accuracy_meters: row.pin_accuracy_meters,
  status: row.status,
  submitted_by: submitterOf(row, row.submitted_by_role),
  rejection_reason: row.rejection_reason,
  total_visit_count: row.total_visit_count,
  customer_status: row.customer_status,
  converted_to_existing_at: row.converted_to_existing_at,
  territory: territoryOf(row),
  approved_at: row.approved_at,
  created_at: row.created_at,
  updated_at: row.updated_at,
});

async function loadChemist(client: DbClient, id: string): Promise<ChemistRow | null> {
  const { rows } = await client.query<ChemistRow>(`${CHEMIST_SELECT} WHERE c2.id = $1`, [id]);
  return rows[0] ?? null;
}

/** A linked doctor must be visible to the caller (RLS = their territory) and not rejected. */
async function assertLinkedDoctorVisible(client: DbClient, doctorId: string | null | undefined): Promise<void> {
  if (!doctorId) return;
  const { rows } = await client.query("SELECT 1 FROM public.doctors WHERE id = $1 AND status::text <> 'REJECTED'", [doctorId]);
  if (rows.length === 0) throw new HttpError(404, "LINKED_DOCTOR_NOT_FOUND");
}

export function chemistRoutes(deps: ChemistDeps): RouteSpec[] {
  const { sessions } = deps;

  const createChemist: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(CreateChemistRequestSchema, req.body);

    try {
      const chemist = await sessions.withSession(actor.userId, actor.role, async (client) => {
        if (!(await microAreaInScope(client, body.micro_area_id))) throw new HttpError(404, "MICRO_AREA_NOT_FOUND");
        await assertLinkedDoctorVisible(client, body.linked_doctor_id);

        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO public.chemists
             (micro_area_id, name, owner_name, phone, email, linked_doctor_id, address, timings, drug_license_number,
              latitude, longitude, pin_accuracy_meters, pin_captured_at, status, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'PENDING_APPROVAL', $14)
           RETURNING id`,
          [
            body.micro_area_id, body.name, body.owner_name ?? null, body.phone ?? null, body.email ?? null,
            body.linked_doctor_id ?? null, body.address ?? null, body.timings ?? null, body.drug_license_number ?? null,
            body.latitude, body.longitude, body.pin_accuracy_meters, body.pin_captured_at ?? new Date().toISOString(),
            actor.userId,
          ],
        );
        const id = rows[0]!.id;
        await writeApprovalLog(client, { type: "chemist", entityId: id, action: "CREATED", actorId: actor.userId });
        return toChemistDto((await loadChemist(client, id))!);
      });
      res.status(201).json({ chemist });
    } catch (err) {
      throw translateDbError(err, DB_ERRORS);
    }
  };

  const listChemists: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListChemistsQuerySchema, req.query);
    const term = query.q ?? query.search;

    const rows = await sessions.withSession(userId, role, async (client) => {
      const result = await client.query<ChemistRow>(
        `${CHEMIST_SELECT}
         WHERE ($1::uuid IS NULL OR a.id = $1::uuid)
           AND ($2::uuid IS NULL OR c2.micro_area_id = $2::uuid)
           AND ($3::text IS NULL OR c2.status::text = $3::text)
           AND ($4::text IS NULL OR c2.name ILIKE $4::text OR c2.code ILIKE $4::text)
           AND ($5::uuid IS NULL OR (c2.created_at, c2.id) < (SELECT x.created_at, x.id FROM public.chemists AS x WHERE x.id = $5::uuid))
         ORDER BY c2.created_at DESC, c2.id DESC
         LIMIT $6`,
        [
          query.areaId ?? null, query.microAreaId ?? null, query.status ?? null,
          term ? likeContains(term) : null, query.cursor ?? null, query.limit + 1,
        ],
      );
      return result.rows;
    });
    const page = toPage(rows, query.limit);
    res.status(200).json({ items: page.items.map(toChemistDto), next_cursor: page.next_cursor });
  };

  const getChemist: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const row = await sessions.withSession(userId, role, (client) => loadChemist(client, id));
    if (!row) throw new HttpError(404, "CHEMIST_NOT_FOUND");
    res.status(200).json({ chemist: toChemistDto(row) });
  };

  const updateChemist: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);

    try {
      const chemist = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const current = await loadChemist(client, id);
        if (!current) throw new HttpError(404, "CHEMIST_NOT_FOUND");

        let fields: readonly string[];
        let body: Record<string, unknown>;
        if (current.status === "ACTIVE" || current.status === "INACTIVE") {
          body = parseInput(UpdateActiveChemistRequestSchema, req.body);
          fields = ACTIVE_FIELDS;
        } else if (current.status === "PENDING_APPROVAL" && current.submitted_by_role === "MR") {
          body = parseInput(UpdatePendingChemistRequestSchema, req.body);
          fields = PENDING_FIELDS;
        } else {
          throw new HttpError(403, "CHEMIST_NOT_EDITABLE");
        }
        await assertLinkedDoctorVisible(client, body.linked_doctor_id as string | null | undefined);

        const { sets, params, changed } = buildUpdate(body, fields, 2);
        const { rowCount } = await client.query(
          `UPDATE public.chemists SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`,
          [id, ...params],
        );
        if (rowCount === 0) throw new HttpError(403, "FORBIDDEN");

        await writeApprovalLog(client, {
          type: "chemist",
          entityId: id,
          action: changed.length === 1 && changed[0] === "linked_doctor_id" ? "CHEMIST_RELINKED" : "EDITED",
          actorId: actor.userId,
          previous: pick({ ...current, linked_doctor_id: current.linked_doctor_id }, changed),
          next: pick(body, changed),
        });
        return toChemistDto((await loadChemist(client, id))!);
      });
      res.status(200).json({ chemist });
    } catch (err) {
      throw translateDbError(err, DB_ERRORS);
    }
  };

  const resubmitPin: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(ResubmitPinRequestSchema, req.body);

    try {
      const chemist = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows } = await client.query<{ status: string; latitude: number; longitude: number }>(
          "SELECT status::text AS status, latitude, longitude FROM public.chemists WHERE id = $1 AND created_by = $2",
          [id, actor.userId],
        );
        const current = rows[0];
        if (!current) throw new HttpError(404, "CHEMIST_NOT_FOUND");
        if (current.status !== "PIN_REDROP_REQUIRED") throw new HttpError(409, "NOT_AWAITING_PIN_REDROP");

        const { rowCount } = await client.query(
          `UPDATE public.chemists
           SET latitude = $2, longitude = $3, pin_accuracy_meters = $4, pin_captured_at = $5,
               status = 'PENDING_APPROVAL', rejection_reason = NULL, updated_at = now()
           WHERE id = $1 AND status::text = 'PIN_REDROP_REQUIRED'`,
          [id, body.latitude, body.longitude, body.pin_accuracy_meters, body.pin_captured_at ?? new Date().toISOString()],
        );
        if (rowCount === 0) throw new HttpError(409, "NOT_AWAITING_PIN_REDROP");

        await writeApprovalLog(client, {
          type: "chemist",
          entityId: id,
          action: "PIN_REDROPPED",
          actorId: actor.userId,
          previous: { latitude: current.latitude, longitude: current.longitude },
          next: { latitude: body.latitude, longitude: body.longitude },
        });
        return toChemistDto((await loadChemist(client, id))!);
      });
      res.status(200).json({ chemist });
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const changeStatus: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(ChangeEntityStatusRequestSchema, req.body);

    try {
      const chemist = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const current = await loadChemist(client, id);
        if (!current) throw new HttpError(404, "CHEMIST_NOT_FOUND");
        if (current.status !== "ACTIVE" && current.status !== "INACTIVE") throw new HttpError(409, "INVALID_STATUS_TRANSITION");
        if (current.status === body.status) throw new HttpError(409, "STATUS_UNCHANGED");

        const { rowCount } = await client.query(
          "UPDATE public.chemists SET status = $2::public.entity_status, updated_at = now() WHERE id = $1",
          [id, body.status],
        );
        if (rowCount === 0) throw new HttpError(403, "FORBIDDEN");

        await writeApprovalLog(client, {
          type: "chemist",
          entityId: id,
          action: "STATUS_CHANGED",
          actorId: actor.userId,
          previous: { status: current.status },
          next: { status: body.status },
          reason: body.reason ?? null,
        });
        return toChemistDto((await loadChemist(client, id))!);
      });
      res.status(200).json({ chemist });
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const protectedFor = (roles: readonly Role[]) => ({ kind: "protected", roles }) as const;

  return [
    { method: "post", path: "/api/chemists", access: protectedFor(SUBMITTERS), handlers: [createChemist] },
    { method: "get", path: "/api/chemists", access: protectedFor(ALL_ROLES), handlers: [listChemists] },
    { method: "get", path: "/api/chemists/:id", access: protectedFor(ALL_ROLES), handlers: [getChemist] },
    { method: "patch", path: "/api/chemists/:id", access: protectedFor(ASM_ONLY), handlers: [updateChemist] },
    { method: "post", path: "/api/chemists/:id/resubmit-pin", access: protectedFor(MR_ONLY), handlers: [resubmitPin] },
    { method: "patch", path: "/api/chemists/:id/status", access: protectedFor(STATUS_CHANGERS), handlers: [changeStatus] },
  ];
}
