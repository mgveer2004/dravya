import {
  ChangeEntityStatusRequestSchema,
  CreateDoctorRequestSchema,
  IdParamsSchema,
  ListDoctorsQuerySchema,
  ResubmitPinRequestSchema,
  UpdateActiveDoctorRequestSchema,
  UpdatePendingDoctorRequestSchema,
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

export type DoctorDeps = { sessions: Sessions };

const SUBMITTERS: readonly Role[] = ["MR", "ASM"];
const ASM_ONLY: readonly Role[] = ["ASM"];
const MR_ONLY: readonly Role[] = ["MR"];
const STATUS_CHANGERS: readonly Role[] = ["ASM", "CEO"];

/** Editable while PENDING_APPROVAL (the ASM fixing an MR's typos) and once approved. The pin never is. */
const PENDING_FIELDS = [
  "full_name", "clinic_name", "specialty", "qualification", "phone", "email", "timings", "date_of_birth", "medical_reg_number",
] as const;
const ACTIVE_FIELDS = PENDING_FIELDS.filter((field) => field !== "full_name");

const DUPLICATE = new HttpError(409, "DUPLICATE_DOCTOR_IN_MICRO_AREA");
const DB_ERRORS = {
  doctors_micro_area_name_clinic_key: DUPLICATE,
  doctors_micro_area_name_reg_key: DUPLICATE,
  doctors_micro_area_name_dob_key: DUPLICATE,
};

type DoctorRow = TerritoryRow &
  SubmitterRow & {
    id: string;
    code: string | null;
    full_name: string;
    clinic_name: string | null;
    specialty: string | null;
    qualification: string | null;
    category: string | null;
    facility_type: string;
    phone: string | null;
    email: string | null;
    timings: string | null;
    address: string | null;
    date_of_birth: string | null;
    medical_reg_number: string | null;
    latitude: number;
    longitude: number;
    pin_accuracy_meters: number;
    status: string;
    submitted_by_role: string;
    rejection_reason: string | null;
    total_visit_count: number;
    approved_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  };

/**
 * Explicit projection. identity_group_id (the hidden multi-clinic link), the generated normalizations
 * and anything not listed here can never reach a client; the request role holds no privilege on them.
 */
const DOCTOR_SELECT = `
  SELECT d.id, d.code, d.full_name, d.clinic_name, d.specialty, d.qualification, d.category, d.facility_type,
         d.phone, d.email, d.timings, d.address, d.date_of_birth::text AS date_of_birth, d.medical_reg_number,
         d.latitude, d.longitude, d.pin_accuracy_meters, d.status::text AS status,
         d.submitted_by_role::text AS submitted_by_role, d.rejection_reason, d.total_visit_count,
         d.approved_at, d.created_at, d.updated_at, d.micro_area_id,
         ${SUBMITTER_SELECT},
         ${TERRITORY_SELECT}
  FROM public.doctors AS d
  LEFT JOIN public.users AS cb ON cb.id = d.created_by
  ${territoryJoins("d.micro_area_id")}`;

export const toDoctorDto = (row: DoctorRow) => ({
  id: row.id,
  code: row.code,
  full_name: row.full_name,
  clinic_name: row.clinic_name,
  specialty: row.specialty,
  qualification: row.qualification,
  category: row.category,
  facility_type: row.facility_type,
  phone: row.phone,
  email: row.email,
  timings: row.timings,
  address: row.address,
  date_of_birth: row.date_of_birth,
  medical_reg_number: row.medical_reg_number,
  latitude: row.latitude,
  longitude: row.longitude,
  pin_accuracy_meters: row.pin_accuracy_meters,
  status: row.status,
  submitted_by: submitterOf(row, row.submitted_by_role),
  rejection_reason: row.rejection_reason,
  total_visit_count: row.total_visit_count,
  territory: territoryOf(row),
  approved_at: row.approved_at,
  created_at: row.created_at,
  updated_at: row.updated_at,
});

async function loadDoctor(client: DbClient, id: string): Promise<DoctorRow | null> {
  const { rows } = await client.query<DoctorRow>(`${DOCTOR_SELECT} WHERE d.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function loadDoctorsByIds(
  client: DbClient,
  ids: readonly string[],
): Promise<Map<string, ReturnType<typeof toDoctorDto>>> {
  const { rows } = await client.query<DoctorRow>(`${DOCTOR_SELECT} WHERE d.id = ANY($1::uuid[])`, [ids]);
  return new Map(rows.map((row) => [row.id, toDoctorDto(row)]));
}

export function doctorRoutes(deps: DoctorDeps): RouteSpec[] {
  const { sessions } = deps;

  const createDoctor: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(CreateDoctorRequestSchema, req.body);

    try {
      const doctor = await sessions.withSession(actor.userId, actor.role, async (client) => {
        // Outside the caller's own Areas / Zones the Micro-Area simply does not exist for them.
        if (!(await microAreaInScope(client, body.micro_area_id))) throw new HttpError(404, "MICRO_AREA_NOT_FOUND");

        // The unique indexes on (micro_area, normalized name + clinic / reg no. / DOB) are the duplicate
        // guard: they hold even against rows RLS hides (an MR cannot see an ASM's pending submission).
        // The database stamps submitted_by_role, forces PENDING_APPROVAL and leaves code NULL.
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO public.doctors
             (micro_area_id, full_name, phone, email, specialty, qualification, category, facility_type, address,
              clinic_name, timings, date_of_birth, medical_reg_number, latitude, longitude, pin_accuracy_meters,
              pin_captured_at, status, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'PENDING_APPROVAL', $18)
           RETURNING id`,
          [
            body.micro_area_id, body.full_name, body.phone ?? null, body.email ?? null, body.specialty ?? null,
            body.qualification ?? null, body.category ?? null, body.facility_type, body.address ?? null,
            body.clinic_name ?? null, body.timings ?? null, body.date_of_birth ?? null, body.medical_reg_number ?? null,
            body.latitude, body.longitude, body.pin_accuracy_meters, body.pin_captured_at ?? new Date().toISOString(),
            actor.userId,
          ],
        );
        const id = rows[0]!.id;
        await writeApprovalLog(client, { type: "doctor", entityId: id, action: "CREATED", actorId: actor.userId });
        return toDoctorDto((await loadDoctor(client, id))!);
      });
      res.status(201).json({ doctor });
    } catch (err) {
      throw translateDbError(err, DB_ERRORS);
    }
  };

  const listDoctors: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListDoctorsQuerySchema, req.query);
    const term = query.q ?? query.search;

    const rows = await sessions.withSession(userId, role, async (client) => {
      const result = await client.query<DoctorRow>(
        `${DOCTOR_SELECT}
         WHERE ($1::uuid IS NULL OR a.id = $1::uuid)
           AND ($2::uuid IS NULL OR d.micro_area_id = $2::uuid)
           AND ($3::text IS NULL OR d.status::text = $3::text)
           AND ($4::text IS NULL OR d.facility_type::text = $4::text)
           AND ($5::text IS NULL OR d.full_name ILIKE $5::text OR d.code ILIKE $5::text)
           AND ($6::uuid IS NULL OR (d.created_at, d.id) < (SELECT x.created_at, x.id FROM public.doctors AS x WHERE x.id = $6::uuid))
         ORDER BY d.created_at DESC, d.id DESC
         LIMIT $7`,
        [
          query.areaId ?? null, query.microAreaId ?? null, query.status ?? null, query.facilityType ?? null,
          term ? likeContains(term) : null, query.cursor ?? null, query.limit + 1,
        ],
      );
      return result.rows;
    });
    const page = toPage(rows, query.limit);
    res.status(200).json({ items: page.items.map(toDoctorDto), next_cursor: page.next_cursor });
  };

  const getDoctor: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const row = await sessions.withSession(userId, role, (client) => loadDoctor(client, id));
    if (!row) throw new HttpError(404, "DOCTOR_NOT_FOUND");
    res.status(200).json({ doctor: toDoctorDto(row) });
  };

  const updateDoctor: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);

    try {
      const doctor = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const current = await loadDoctor(client, id);
        if (!current) throw new HttpError(404, "DOCTOR_NOT_FOUND");

        // The editable shape depends on the lifecycle stage. An approved doctor's name, pin, code and
        // visit count are not even in the active schema (unknown key -> 400); the database trigger
        // enforces the same lock for any other path.
        let fields: readonly string[];
        let body: Record<string, unknown>;
        if (current.status === "ACTIVE" || current.status === "INACTIVE") {
          body = parseInput(UpdateActiveDoctorRequestSchema, req.body);
          fields = ACTIVE_FIELDS;
        } else if (current.status === "PENDING_APPROVAL" && current.submitted_by_role === "MR") {
          body = parseInput(UpdatePendingDoctorRequestSchema, req.body);
          fields = PENDING_FIELDS;
        } else {
          throw new HttpError(403, "DOCTOR_NOT_EDITABLE");
        }

        const { sets, params, changed } = buildUpdate(body, fields, 2);
        const { rowCount } = await client.query(
          `UPDATE public.doctors SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`,
          [id, ...params],
        );
        if (rowCount === 0) throw new HttpError(403, "FORBIDDEN");

        // Adding / changing date_of_birth or medical_reg_number re-runs the same-RBM matcher: it is an
        // AFTER UPDATE trigger on exactly those columns, so no code path can skip it.
        await writeApprovalLog(client, {
          type: "doctor",
          entityId: id,
          action: "EDITED",
          actorId: actor.userId,
          previous: pick(current, changed),
          next: pick(body, changed),
        });
        return toDoctorDto((await loadDoctor(client, id))!);
      });
      res.status(200).json({ doctor });
    } catch (err) {
      throw translateDbError(err, DB_ERRORS);
    }
  };

  const resubmitPin: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(ResubmitPinRequestSchema, req.body);

    try {
      const doctor = await sessions.withSession(actor.userId, actor.role, async (client) => {
        // Only the submitting MR's own row: anyone else gets the same 404 as for a missing id.
        const { rows } = await client.query<{ status: string; latitude: number; longitude: number }>(
          "SELECT status::text AS status, latitude, longitude FROM public.doctors WHERE id = $1 AND created_by = $2",
          [id, actor.userId],
        );
        const current = rows[0];
        if (!current) throw new HttpError(404, "DOCTOR_NOT_FOUND");
        if (current.status !== "PIN_REDROP_REQUIRED") throw new HttpError(409, "NOT_AWAITING_PIN_REDROP");

        const { rowCount } = await client.query(
          `UPDATE public.doctors
           SET latitude = $2, longitude = $3, pin_accuracy_meters = $4, pin_captured_at = $5,
               status = 'PENDING_APPROVAL', rejection_reason = NULL, updated_at = now()
           WHERE id = $1 AND status::text = 'PIN_REDROP_REQUIRED'`,
          [id, body.latitude, body.longitude, body.pin_accuracy_meters, body.pin_captured_at ?? new Date().toISOString()],
        );
        if (rowCount === 0) throw new HttpError(409, "NOT_AWAITING_PIN_REDROP");

        await writeApprovalLog(client, {
          type: "doctor",
          entityId: id,
          action: "PIN_REDROPPED",
          actorId: actor.userId,
          previous: { latitude: current.latitude, longitude: current.longitude },
          next: { latitude: body.latitude, longitude: body.longitude },
        });
        return toDoctorDto((await loadDoctor(client, id))!);
      });
      res.status(200).json({ doctor });
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const changeStatus: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(ChangeEntityStatusRequestSchema, req.body);

    try {
      const doctor = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const current = await loadDoctor(client, id);
        if (!current) throw new HttpError(404, "DOCTOR_NOT_FOUND");
        if (current.status !== "ACTIVE" && current.status !== "INACTIVE") throw new HttpError(409, "INVALID_STATUS_TRANSITION");
        if (current.status === body.status) throw new HttpError(409, "STATUS_UNCHANGED");

        const { rowCount } = await client.query(
          "UPDATE public.doctors SET status = $2::public.entity_status, updated_at = now() WHERE id = $1",
          [id, body.status],
        );
        if (rowCount === 0) throw new HttpError(403, "FORBIDDEN");

        await writeApprovalLog(client, {
          type: "doctor",
          entityId: id,
          action: "STATUS_CHANGED",
          actorId: actor.userId,
          previous: { status: current.status },
          next: { status: body.status },
          reason: body.reason ?? null,
        });
        return toDoctorDto((await loadDoctor(client, id))!);
      });
      res.status(200).json({ doctor });
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const protectedFor = (roles: readonly Role[]) => ({ kind: "protected", roles }) as const;

  return [
    { method: "post", path: "/api/doctors", access: protectedFor(SUBMITTERS), handlers: [createDoctor] },
    { method: "get", path: "/api/doctors", access: protectedFor(ALL_ROLES), handlers: [listDoctors] },
    { method: "get", path: "/api/doctors/:id", access: protectedFor(ALL_ROLES), handlers: [getDoctor] },
    { method: "patch", path: "/api/doctors/:id", access: protectedFor(ASM_ONLY), handlers: [updateDoctor] },
    { method: "post", path: "/api/doctors/:id/resubmit-pin", access: protectedFor(MR_ONLY), handlers: [resubmitPin] },
    { method: "patch", path: "/api/doctors/:id/status", access: protectedFor(STATUS_CHANGERS), handlers: [changeStatus] },
  ];
}
