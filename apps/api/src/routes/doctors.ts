import {
  ChangeEntityStatusRequestSchema,
  CreateDoctorRequestSchema,
  IdParamsSchema,
  ListDoctorsQuerySchema,
  ListMainGatesQuerySchema,
  MR_DOCTOR_EDITABLE_FIELDS,
  MR_DOCTOR_FILL_ONCE_FIELDS,
  MrUpdateDoctorRequestSchema,
  ResubmitPinRequestSchema,
  UpdateActiveDoctorRequestSchema,
  UpdatePendingDoctorRequestSchema,
  type CreateDoctorRequest,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import {
  assertFillOnce,
  buildUpdate,
  FILL_ONCE_DB_ERROR,
  microAreaInScope,
  mrMayEdit,
  pendingLinksOf,
  pick,
  SUBMITTER_SELECT,
  submitterOf,
  TERRITORY_SELECT,
  territoryJoins,
  territoryOf,
  visitCountsJoin,
  visitCountsOf,
  visitCountsSelect,
  writeApprovalLog,
  type PendingLinkRow,
  type SubmitterRow,
  type TerritoryRow,
  type VisitCountsRow,
} from "./entity-common.ts";
import {
  assertInitialLinks,
  insertPendingLinks,
  isClientUuidConflict,
  linkedChemistsOf,
  linkedChemistsSelect,
  loadChemistParties,
  translateEntityDbError,
} from "./entity-links.ts";
import { likeContains, toPage, translateDbError } from "./territory-common.ts";

export type DoctorDeps = { sessions: Sessions };

const SUBMITTERS: readonly Role[] = ["MR", "ASM"];
/** The ASM edits per lifecycle stage; the MR edits only the 3-tier profile fields of MrUpdateDoctorRequestSchema. */
const EDITORS: readonly Role[] = ["MR", "ASM"];
const MR_ONLY: readonly Role[] = ["MR"];
const STATUS_CHANGERS: readonly Role[] = ["ASM", "CEO"];

/** Editable while PENDING_APPROVAL (the ASM fixing an MR's typos) and once approved. The pin never is. */
const PENDING_FIELDS = [
  "full_name", "clinic_name", "specialty", "qualification", "category", "gender", "opd_window", "phone", "whatsapp_number",
  "email", "timings", "date_of_birth", "medical_reg_number",
] as const;
const ACTIVE_FIELDS = PENDING_FIELDS.filter((field) => field !== "full_name");
const MR_FIELDS = [...MR_DOCTOR_EDITABLE_FIELDS, ...MR_DOCTOR_FILL_ONCE_FIELDS] as const;

const DUPLICATE = new HttpError(409, "DUPLICATE_DOCTOR_IN_MICRO_AREA");
const DB_ERRORS = {
  doctors_micro_area_name_clinic_key: DUPLICATE,
  doctors_micro_area_name_reg_key: DUPLICATE,
  doctors_micro_area_name_dob_key: DUPLICATE,
  ...FILL_ONCE_DB_ERROR,
};

type DoctorRow = TerritoryRow &
  SubmitterRow &
  VisitCountsRow &
  PendingLinkRow & {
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
    gender: string | null;
    is_dispensing: boolean;
    opd_window: string | null;
    whatsapp_number: string | null;
    shared_pin_doctor_id: string | null;
    latitude: number;
    longitude: number;
    pin_accuracy_meters: number;
    gps_anchor_lat: number | null;
    gps_anchor_lng: number | null;
    gps_accuracy_meters: number | null;
    nearest_duplicate_distance_m: number | null;
    client_uuid: string | null;
    status: string;
    submitted_by_role: string;
    rejection_reason: string | null;
    total_visit_count: number;
    approved_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
    linked_chemists: unknown;
  };

/**
 * Explicit projection. identity_group_id (the hidden multi-clinic link), the generated normalizations
 * and anything not listed here can never reach a client; the request role holds no privilege on them.
 */
const DOCTOR_SELECT = `
  SELECT d.id, d.code, d.full_name, d.clinic_name, d.specialty, d.qualification, d.category, d.facility_type,
         d.phone, d.email, d.timings, d.address, d.date_of_birth::text AS date_of_birth, d.medical_reg_number,
         d.gender, d.is_dispensing, d.opd_window, d.whatsapp_number, d.shared_pin_doctor_id,
         d.latitude, d.longitude, d.pin_accuracy_meters, d.gps_anchor_lat, d.gps_anchor_lng, d.gps_accuracy_meters,
         d.nearest_duplicate_distance_m, d.client_uuid, d.status::text AS status,
         d.submitted_by_role::text AS submitted_by_role, d.rejection_reason, d.total_visit_count,
         d.approved_at, d.created_at, d.updated_at, d.micro_area_id,
         ${SUBMITTER_SELECT},
         ${TERRITORY_SELECT},
         ${visitCountsSelect},
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object('id', r.id, 'chemist_id', r.chemist_id, 'chemist_name', pc.name, 'created_at', r.created_at)
                            ORDER BY r.created_at, r.id)
           FROM public.entity_link_requests AS r
           JOIN public.chemists AS pc ON pc.id = r.chemist_id
           WHERE r.doctor_id = d.id AND r.status = 'PENDING_APPROVAL'
         ), '[]'::jsonb) AS pending_links,
         ${linkedChemistsSelect("d.id")}
  FROM public.doctors AS d
  LEFT JOIN public.users AS cb ON cb.id = d.created_by
  ${visitCountsJoin("doctor_id", "d.id")}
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
  gender: row.gender,
  is_dispensing: row.is_dispensing,
  opd_window: row.opd_window,
  whatsapp_number: row.whatsapp_number,
  /** Set when this doctor shares a Main Gate hospital pin (the gate doctor's id). */
  shared_facility_id: row.shared_pin_doctor_id,
  latitude: row.latitude,
  longitude: row.longitude,
  pin_accuracy_meters: row.pin_accuracy_meters,
  gps_anchor_lat: row.gps_anchor_lat,
  gps_anchor_lng: row.gps_anchor_lng,
  gps_accuracy_meters: row.gps_accuracy_meters,
  nearest_duplicate_distance_m: row.nearest_duplicate_distance_m,
  client_uuid: row.client_uuid,
  linked_chemists: linkedChemistsOf(row),
  status: row.status,
  submitted_by: submitterOf(row, row.submitted_by_role),
  rejection_reason: row.rejection_reason,
  total_visit_count: row.total_visit_count,
  ...visitCountsOf(row),
  pending_link_requests: pendingLinksOf<{ id: string; chemist_id: string; chemist_name: string; created_at: string }>(row).map(
    (link) => ({ id: link.id, chemist: { id: link.chemist_id, name: link.chemist_name }, created_at: link.created_at }),
  ),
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

type MainGateRow = {
  id: string;
  code: string | null;
  clinic_name: string | null;
  gate_doctor_name: string;
  address: string | null;
  latitude: number;
  longitude: number;
  doctor_count: number;
};

type GateRow = {
  id: string;
  status: string;
  facility_type: string;
  micro_area_id: string;
  clinic_name: string | null;
  latitude: number;
  longitude: number;
  pin_accuracy_meters: number;
  pin_captured_at: Date | string;
};

/**
 * Rule 3A: a doctor joining an existing hospital reuses the pin-owning gate's pin (any doctor of the campus may be
 * named; it resolves to the gate). The gate must be visible, an ACTIVE MAIN_GATE, and in the same Micro-Area. A
 * FRONT_DOOR clinic is one doctor's own door and can never be joined.
 */
async function resolveMainGate(client: DbClient, facilityId: string, microAreaId: string): Promise<GateRow> {
  const { rows } = await client.query<GateRow>(
    `SELECT g.id, g.status::text AS status, g.facility_type::text AS facility_type, g.micro_area_id, g.clinic_name,
            g.latitude, g.longitude, g.pin_accuracy_meters, g.pin_captured_at
     FROM public.doctors AS d
     JOIN public.doctors AS g ON g.id = COALESCE(d.shared_pin_doctor_id, d.id)
     WHERE d.id = $1`,
    [facilityId],
  );
  const gate = rows[0];
  const detail = (message: string) => [{ path: "existing_facility_id", message }];
  if (!gate) throw new HttpError(404, "FACILITY_NOT_FOUND", detail("Hospital not found"));
  if (gate.facility_type !== "MAIN_GATE") throw new HttpError(409, "FACILITY_NOT_MAIN_GATE", detail("A Front Door clinic cannot be shared"));
  if (gate.status !== "ACTIVE") throw new HttpError(409, "FACILITY_NOT_ACTIVE", detail("Hospital is not approved"));
  if (gate.micro_area_id !== microAreaId) throw new HttpError(400, "FACILITY_MICRO_AREA_MISMATCH", detail("Hospital is in another Micro-Area"));
  return gate;
}

export function doctorRoutes(deps: DoctorDeps): RouteSpec[] {
  const { sessions } = deps;

  /** Our own earlier submission with this client_uuid (offline retry), or null. Someone else's uuid is a 409. */
  async function priorSubmission(client: DbClient, clientUuid: string, actorId: string): Promise<DoctorRow | null> {
    const { rows } = await client.query<{ id: string; created_by: string | null }>(
      "SELECT id, created_by FROM public.doctors WHERE client_uuid = $1",
      [clientUuid],
    );
    const prior = rows[0];
    if (!prior) return null;
    if (prior.created_by !== actorId) throw new HttpError(409, "CLIENT_UUID_CONFLICT");
    return loadDoctor(client, prior.id);
  }

  async function insertDoctor(client: DbClient, actorId: string, body: CreateDoctorRequest): Promise<DoctorRow> {
    // Outside the caller's own Areas / Zones the Micro-Area simply does not exist for them.
    if (!(await microAreaInScope(client, body.micro_area_id))) throw new HttpError(404, "MICRO_AREA_NOT_FOUND");
    const areaId = (await client.query<{ area_id: string }>("SELECT area_id FROM public.micro_areas WHERE id = $1", [body.micro_area_id]))
      .rows[0]!.area_id;

    const gate = body.existing_facility_id ? await resolveMainGate(client, body.existing_facility_id, body.micro_area_id) : null;
    const pin = gate
      ? { latitude: gate.latitude, longitude: gate.longitude, accuracy: gate.pin_accuracy_meters, capturedAt: gate.pin_captured_at }
      : {
          latitude: body.latitude!,
          longitude: body.longitude!,
          accuracy: body.pin_accuracy_meters!,
          capturedAt: body.pin_captured_at ?? new Date().toISOString(),
        };

    // Rule 2A: a dispensing doctor dispenses from the clinic and has zero linked chemists (the schema already
    // refuses a non-empty list; the database refuses any later link).
    const links = body.is_dispensing ? [] : (body.linked_chemists ?? []).map((l) => ({ partnerId: l.chemist_id, tier: l.link_tier }));
    assertInitialLinks({
      side: "chemist",
      links,
      partners: await loadChemistParties(client, links.map((l) => l.partnerId)),
      pin,
      areaId,
    });

    // The unique indexes on (micro_area, normalized name + clinic / reg no. / DOB) are the duplicate guard:
    // they hold even against rows RLS hides. The database stamps submitted_by_role, forces PENDING_APPROVAL,
    // leaves code NULL, re-checks the anchor gap and records nearest_duplicate_distance_m. The schema already
    // pinned latitude / longitude to the live anchor; a caller without one sends the live fix as the pin itself.
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO public.doctors
         (micro_area_id, full_name, gender, phone, whatsapp_number, email, specialty, qualification, category,
          facility_type, address, clinic_name, timings, date_of_birth, medical_reg_number, is_dispensing, opd_window,
          latitude, longitude, pin_accuracy_meters, pin_captured_at, gps_anchor_lat, gps_anchor_lng, gps_accuracy_meters,
          shared_pin_doctor_id, client_uuid, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23,
               $24, $25, $26, 'PENDING_APPROVAL', $27)
       RETURNING id`,
      [
        body.micro_area_id, body.full_name, body.gender ?? null, body.phone ?? null, body.whatsapp_number ?? null,
        body.email ?? null, body.specialty ?? null, body.qualification ?? null, body.category ?? null, body.facility_type,
        body.address ?? null, body.clinic_name ?? gate?.clinic_name ?? null, body.timings ?? null, body.date_of_birth ?? null,
        body.medical_reg_number ?? null, body.is_dispensing ?? false, body.opd_window ?? null,
        pin.latitude, pin.longitude, pin.accuracy, pin.capturedAt,
        gate ? null : (body.gps_anchor_lat ?? pin.latitude), gate ? null : (body.gps_anchor_lng ?? pin.longitude),
        gate ? null : (body.gps_accuracy_meters ?? pin.accuracy),
        gate?.id ?? null, body.client_uuid ?? null, actorId,
      ],
    );
    const id = rows[0]!.id;
    await insertPendingLinks(client, links.map((l) => ({ doctorId: id, chemistId: l.partnerId, tier: l.tier })), actorId);
    await writeApprovalLog(client, {
      type: "doctor",
      entityId: id,
      action: "CREATED",
      actorId,
      ...(links.length > 0 || gate ? { next: { joined_facility_id: gate?.id ?? null, linked_chemists: body.linked_chemists ?? [] } } : {}),
    });
    return (await loadDoctor(client, id))!;
  }

  const createDoctor: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(CreateDoctorRequestSchema, req.body);

    let outcome: { replay: boolean; row: DoctorRow };
    try {
      outcome = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const prior = body.client_uuid ? await priorSubmission(client, body.client_uuid, actor.userId) : null;
        if (prior) return { replay: true, row: prior };
        return { replay: false, row: await insertDoctor(client, actor.userId, body) };
      });
    } catch (err) {
      if (!body.client_uuid || !isClientUuidConflict(err, "doctors_client_uuid_key")) throw translateEntityDbError(err, DB_ERRORS);
      // A concurrent replay of the same submission won the race (or the uuid belongs to a row we cannot see).
      const prior = await sessions.withSession(actor.userId, actor.role, (client) => priorSubmission(client, body.client_uuid!, actor.userId));
      if (!prior) throw new HttpError(409, "CLIENT_UUID_CONFLICT");
      outcome = { replay: true, row: prior };
    }
    res.status(outcome.replay ? 200 : 201).json({ doctor: toDoctorDto(outcome.row) });
  };

  /** ACTIVE Main Gate hospitals (the pin-owning gate doctor) of one Micro-Area, for "Join Existing Hospital". */
  const listMainGates: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListMainGatesQuerySchema, req.query);
    const term = query.search;

    const rows = await sessions.withSession(userId, role, async (client) => {
      const result = await client.query<MainGateRow>(
        `SELECT g.id, g.code, g.clinic_name, g.full_name AS gate_doctor_name, g.address, g.latitude, g.longitude,
                1 + (SELECT count(*)::int FROM public.doctors AS j
                     WHERE j.shared_pin_doctor_id = g.id AND j.status::text = 'ACTIVE') AS doctor_count
         FROM public.doctors AS g
         WHERE g.micro_area_id = $1 AND g.facility_type::text = 'MAIN_GATE' AND g.shared_pin_doctor_id IS NULL
           AND g.status::text = 'ACTIVE'
           AND ($2::text IS NULL OR g.clinic_name ILIKE $2::text OR g.full_name ILIKE $2::text OR g.code ILIKE $2::text)
           AND ($3::uuid IS NULL OR (g.created_at, g.id) > (SELECT x.created_at, x.id FROM public.doctors AS x WHERE x.id = $3::uuid))
         ORDER BY g.created_at, g.id
         LIMIT $4`,
        [query.microAreaId, term ? likeContains(term) : null, query.cursor ?? null, query.limit + 1],
      );
      return result.rows;
    });
    const page = toPage(rows, query.limit);
    res.status(200).json({ items: page.items.map((row) => ({ ...row, doctor_count: Number(row.doctor_count) })), next_cursor: page.next_cursor });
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

        // The editable shape depends on the caller and the lifecycle stage. An approved doctor's name, pin, code and
        // visit count are not even in the active schema (unknown key -> 400); the database trigger
        // enforces the same lock for any other path.
        let fields: readonly string[];
        let body: Record<string, unknown>;
        if (actor.role === "MR") {
          if (!mrMayEdit(current, actor.userId)) throw new HttpError(403, "DOCTOR_NOT_EDITABLE");
          body = parseInput(MrUpdateDoctorRequestSchema, req.body);
          assertFillOnce(current, body, MR_DOCTOR_FILL_ONCE_FIELDS);
          fields = MR_FIELDS;
        } else if (current.status === "ACTIVE" || current.status === "INACTIVE") {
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
           SET latitude = $2, longitude = $3, pin_accuracy_meters = $4, pin_captured_at = $5,               status = 'PENDING_APPROVAL', rejection_reason = NULL, updated_at = now()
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
    // Registered before /:id so "main-gates" is never parsed as an id.
    { method: "get", path: "/api/doctors/main-gates", access: protectedFor(SUBMITTERS), handlers: [listMainGates] },
    { method: "get", path: "/api/doctors/:id", access: protectedFor(ALL_ROLES), handlers: [getDoctor] },
    { method: "patch", path: "/api/doctors/:id", access: protectedFor(EDITORS), handlers: [updateDoctor] },
    { method: "post", path: "/api/doctors/:id/resubmit-pin", access: protectedFor(MR_ONLY), handlers: [resubmitPin] },
    { method: "patch", path: "/api/doctors/:id/status", access: protectedFor(STATUS_CHANGERS), handlers: [changeStatus] },
  ];
}
