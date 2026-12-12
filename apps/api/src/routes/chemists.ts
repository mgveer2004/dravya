import {
  ChangeEntityStatusRequestSchema,
  CreateChemistRequestSchema,
  IdParamsSchema,
  ListChemistsQuerySchema,
  MR_CHEMIST_EDITABLE_FIELDS,
  MR_CHEMIST_FILL_ONCE_FIELDS,
  MrUpdateChemistRequestSchema,
  ResubmitPinRequestSchema,
  UpdateActiveChemistRequestSchema,
  UpdatePendingChemistRequestSchema,
  type ChemistLinkTier,
  type CreateChemistRequest,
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
  assertLinkDistance,
  insertPendingLinks,
  isClientUuidConflict,
  linkedDoctorsOf,
  linkedDoctorsSelect,
  loadDoctorParties,
  translateEntityDbError,
  type PlannedLink,
} from "./entity-links.ts";
import { likeContains, toPage, translateDbError } from "./territory-common.ts";

export type ChemistDeps = { sessions: Sessions };

const SUBMITTERS: readonly Role[] = ["MR", "ASM"];
/** The ASM edits per lifecycle stage; the MR edits only the 3-tier profile fields of MrUpdateChemistRequestSchema. */
const EDITORS: readonly Role[] = ["MR", "ASM"];
const MR_ONLY: readonly Role[] = ["MR"];
const STATUS_CHANGERS: readonly Role[] = ["ASM", "CEO"];

const PENDING_FIELDS = [
  "name", "owner_name", "linked_doctor_id", "phone", "whatsapp_number", "email", "timings", "address", "drug_license_number",
  "customer_status",
] as const;
const ACTIVE_FIELDS = PENDING_FIELDS.filter((field) => field !== "name");
const MR_FIELDS = [...MR_CHEMIST_EDITABLE_FIELDS, ...MR_CHEMIST_FILL_ONCE_FIELDS] as const;

const DB_ERRORS = {
  // "MedPlus" in two Micro-Areas is fine (chain pharmacies); twice in one is not.
  chemists_micro_area_name_key: new HttpError(409, "DUPLICATE_CHEMIST_IN_MICRO_AREA"),
  chemists_drug_license_key: new HttpError(409, "DUPLICATE_DRUG_LICENSE"),
  ...FILL_ONCE_DB_ERROR,
};

type ChemistRow = TerritoryRow &
  SubmitterRow &
  VisitCountsRow &
  PendingLinkRow & {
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
    whatsapp_number: string | null;
    latitude: number;
    longitude: number;
    pin_accuracy_meters: number;
    gps_anchor_lat: number | null;
    gps_anchor_lng: number | null;
    gps_accuracy_meters: number | null;
    nearest_duplicate_distance_m: number | null;
    client_uuid: string | null;
    linked_doctors: unknown;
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
         c2.whatsapp_number, c2.latitude, c2.longitude, c2.pin_accuracy_meters, c2.gps_anchor_lat, c2.gps_anchor_lng,
         c2.gps_accuracy_meters, c2.nearest_duplicate_distance_m, c2.client_uuid, c2.status::text AS status,
         c2.submitted_by_role::text AS submitted_by_role, c2.rejection_reason, c2.total_visit_count,
         c2.customer_status, c2.converted_to_existing_at, c2.approved_at, c2.created_at, c2.updated_at, c2.micro_area_id,
         ${SUBMITTER_SELECT},
         ${TERRITORY_SELECT},
         ${visitCountsSelect},
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object('id', r.id, 'doctor_id', r.doctor_id, 'doctor_name', pd.full_name, 'created_at', r.created_at)
                            ORDER BY r.created_at, r.id)
           FROM public.entity_link_requests AS r
           JOIN public.doctors AS pd ON pd.id = r.doctor_id
           WHERE r.chemist_id = c2.id AND r.status = 'PENDING_APPROVAL'
         ), '[]'::jsonb) AS pending_links,
         ${linkedDoctorsSelect("c2.id")}
  FROM public.chemists AS c2
  LEFT JOIN public.users AS cb ON cb.id = c2.created_by
  LEFT JOIN public.doctors AS ld ON ld.id = c2.linked_doctor_id
  ${visitCountsJoin("chemist_id", "c2.id")}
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
  whatsapp_number: row.whatsapp_number,
  /** Legacy single link: the chemist's best link (ACTIVE first, then PRIMARY > SECONDARY > TERRITORY). */
  linked_doctor: row.linked_doctor_id
    ? { id: row.linked_doctor_id, code: row.linked_doctor_code, full_name: row.linked_doctor_name }
    : null,
  linked_doctors: linkedDoctorsOf(row),
  latitude: row.latitude,
  longitude: row.longitude,
  pin_accuracy_meters: row.pin_accuracy_meters,
  gps_anchor_lat: row.gps_anchor_lat,
  gps_anchor_lng: row.gps_anchor_lng,
  gps_accuracy_meters: row.gps_accuracy_meters,
  nearest_duplicate_distance_m: row.nearest_duplicate_distance_m,
  client_uuid: row.client_uuid,
  status: row.status,
  submitted_by: submitterOf(row, row.submitted_by_role),
  rejection_reason: row.rejection_reason,
  total_visit_count: row.total_visit_count,
  ...visitCountsOf(row),
  pending_link_requests: pendingLinksOf<{ id: string; doctor_id: string; doctor_name: string; created_at: string }>(row).map(
    (link) => ({ id: link.id, doctor: { id: link.doctor_id, name: link.doctor_name }, created_at: link.created_at }),
  ),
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

/** Our own earlier submission with this client_uuid (offline retry), or null. Someone else's uuid is a 409. */
async function priorSubmission(client: DbClient, clientUuid: string, actorId: string): Promise<ChemistRow | null> {
  const { rows } = await client.query<{ id: string; created_by: string | null }>(
    "SELECT id, created_by FROM public.chemists WHERE client_uuid = $1",
    [clientUuid],
  );
  const prior = rows[0];
  if (!prior) return null;
  if (prior.created_by !== actorId) throw new HttpError(409, "CLIENT_UUID_CONFLICT");
  return loadChemist(client, prior.id);
}

async function insertChemist(client: DbClient, actorId: string, body: CreateChemistRequest): Promise<ChemistRow> {
  if (!(await microAreaInScope(client, body.micro_area_id))) throw new HttpError(404, "MICRO_AREA_NOT_FOUND");
  const areaId = (await client.query<{ area_id: string }>("SELECT area_id FROM public.micro_areas WHERE id = $1", [body.micro_area_id]))
    .rows[0]!.area_id;

  const requested = body.linked_doctors?.map((l) => ({ partnerId: l.doctor_id, tier: l.link_tier })) ??
    (body.linked_doctor_id ? [{ partnerId: body.linked_doctor_id, tier: "PRIMARY" as ChemistLinkTier }] : []);
  const partners = await loadDoctorParties(client, requested.map((l) => l.partnerId));
  // The legacy single `linked_doctor_id` never displaces a doctor's existing Primary chemist.
  const links: PlannedLink[] = body.linked_doctors
    ? requested
    : requested.map((l) => ({ ...l, tier: partners.get(l.partnerId)?.has_active_primary ? "SECONDARY" : "PRIMARY" }));
  assertInitialLinks({ side: "doctor", links, partners, pin: { latitude: body.latitude, longitude: body.longitude }, areaId });

  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.chemists
       (micro_area_id, name, owner_name, phone, whatsapp_number, email, address, timings, drug_license_number,
        customer_status, latitude, longitude, pin_accuracy_meters, pin_captured_at, gps_anchor_lat, gps_anchor_lng,
        gps_accuracy_meters, client_uuid, status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 'PENDING_APPROVAL', $19)
     RETURNING id`,
    [
      body.micro_area_id, body.name, body.owner_name ?? null, body.phone ?? null, body.whatsapp_number ?? null,
      body.email ?? null, body.address ?? null, body.timings ?? null, body.drug_license_number ?? null,
      body.customer_status ?? "NEW", body.latitude, body.longitude, body.pin_accuracy_meters,
      body.pin_captured_at ?? new Date().toISOString(), body.gps_anchor_lat ?? body.latitude, body.gps_anchor_lng ?? body.longitude,
      body.gps_accuracy_meters ?? body.pin_accuracy_meters, body.client_uuid ?? null, actorId,
    ],
  );
  const id = rows[0]!.id;
  await insertPendingLinks(client, links.map((l) => ({ doctorId: l.partnerId, chemistId: id, tier: l.tier })), actorId);
  await writeApprovalLog(client, {
    type: "chemist",
    entityId: id,
    action: "CREATED",
    actorId,
    ...(links.length > 0 ? { next: { linked_doctors: links.map((l) => ({ doctor_id: l.partnerId, link_tier: l.tier })) } } : {}),
  });
  return (await loadChemist(client, id))!;
}

/**
 * Legacy single-link edit by the ASM (`linked_doctor_id` on PATCH). The column is now a read-only mirror, so the
 * edit is applied to doctor_chemist_links: `null` retires every open link; a doctor id replaces them with one link
 * (ACTIVE when both parties are ACTIVE, else pending until approval), PRIMARY unless the doctor already has one.
 */
async function applyLegacyRelink(client: DbClient, chemist: ChemistRow, doctorId: string | null, actorId: string): Promise<void> {
  if (doctorId !== null) {
    const partner = (await loadDoctorParties(client, [doctorId])).get(doctorId);
    if (!partner || partner.status === "REJECTED") throw new HttpError(404, "LINKED_DOCTOR_NOT_FOUND");
    if (partner.is_dispensing) throw new HttpError(400, "DISPENSING_DOCTOR_HAS_NO_CHEMISTS");
    if (partner.area_id !== chemist.area_id) throw new HttpError(400, "LINK_AREA_MISMATCH");
    assertLinkDistance({ latitude: chemist.latitude, longitude: chemist.longitude }, partner, "linked_doctor_id");
  }

  await client.query(
    `UPDATE public.doctor_chemist_links SET status = 'REJECTED'
     WHERE chemist_id = $1 AND status <> 'REJECTED' AND ($2::uuid IS NULL OR doctor_id <> $2::uuid)`,
    [chemist.id, doctorId],
  );
  if (doctorId === null) return;

  await client.query(
    `INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, status, requested_by, approved_by, approved_at)
     SELECT d.id, c.id,
            CASE WHEN EXISTS (SELECT 1 FROM public.doctor_chemist_links AS p
                              WHERE p.doctor_id = d.id AND p.link_tier = 'PRIMARY' AND p.status = 'ACTIVE')
                 THEN 'SECONDARY' ELSE 'PRIMARY' END,
            CASE WHEN d.status::text = 'ACTIVE' AND c.status::text = 'ACTIVE' THEN 'ACTIVE' ELSE 'PENDING_APPROVAL' END,
            $3,
            CASE WHEN d.status::text = 'ACTIVE' AND c.status::text = 'ACTIVE' THEN $3::uuid END,
            CASE WHEN d.status::text = 'ACTIVE' AND c.status::text = 'ACTIVE' THEN now() END
     FROM public.doctors AS d, public.chemists AS c
     WHERE d.id = $1 AND c.id = $2
       AND NOT EXISTS (SELECT 1 FROM public.doctor_chemist_links AS l
                       WHERE l.doctor_id = d.id AND l.chemist_id = c.id AND l.status <> 'REJECTED')`,
    [doctorId, chemist.id, actorId],
  );
}

export function chemistRoutes(deps: ChemistDeps): RouteSpec[] {
  const { sessions } = deps;

  const createChemist: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(CreateChemistRequestSchema, req.body);

    let outcome: { replay: boolean; row: ChemistRow };
    try {
      outcome = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const prior = body.client_uuid ? await priorSubmission(client, body.client_uuid, actor.userId) : null;
        if (prior) return { replay: true, row: prior };
        return { replay: false, row: await insertChemist(client, actor.userId, body) };
      });
    } catch (err) {
      if (!body.client_uuid || !isClientUuidConflict(err, "chemists_client_uuid_key")) throw translateEntityDbError(err, DB_ERRORS);
      const prior = await sessions.withSession(actor.userId, actor.role, (client) => priorSubmission(client, body.client_uuid!, actor.userId));
      if (!prior) throw new HttpError(409, "CLIENT_UUID_CONFLICT");
      outcome = { replay: true, row: prior };
    }
    res.status(outcome.replay ? 200 : 201).json({ chemist: toChemistDto(outcome.row) });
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
        if (actor.role === "MR") {
          if (!mrMayEdit(current, actor.userId)) throw new HttpError(403, "CHEMIST_NOT_EDITABLE");
          body = parseInput(MrUpdateChemistRequestSchema, req.body);
          assertFillOnce(current, body, MR_CHEMIST_FILL_ONCE_FIELDS);
          fields = MR_FIELDS;
        } else if (current.status === "ACTIVE" || current.status === "INACTIVE") {
          body = parseInput(UpdateActiveChemistRequestSchema, req.body);
          fields = ACTIVE_FIELDS;
        } else if (current.status === "PENDING_APPROVAL" && current.submitted_by_role === "MR") {
          body = parseInput(UpdatePendingChemistRequestSchema, req.body);
          fields = PENDING_FIELDS;
        } else {
          throw new HttpError(403, "CHEMIST_NOT_EDITABLE");
        }
        const relink = body.linked_doctor_id as string | null | undefined;
        if (relink !== undefined) await applyLegacyRelink(client, current, relink, actor.userId);

        const { sets, params, changed } = buildUpdate(body, fields.filter((field) => field !== "linked_doctor_id"), 2);
        const { rowCount } = await client.query(
          `UPDATE public.chemists SET ${[...sets, "updated_at = now()"].join(", ")} WHERE id = $1`,
          [id, ...params],
        );
        if (rowCount === 0) throw new HttpError(403, "FORBIDDEN");

        const logged = relink === undefined ? changed : [...changed, "linked_doctor_id"];
        await writeApprovalLog(client, {
          type: "chemist",
          entityId: id,
          action: logged.length === 1 && logged[0] === "linked_doctor_id" ? "CHEMIST_RELINKED" : "EDITED",
          actorId: actor.userId,
          previous: pick(current, logged),
          next: pick(body, logged),
        });
        return toChemistDto((await loadChemist(client, id))!);
      });
      res.status(200).json({ chemist });
    } catch (err) {
      throw translateEntityDbError(err, DB_ERRORS);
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
           SET latitude = $2, longitude = $3, pin_accuracy_meters = $4, pin_captured_at = $5,               status = 'PENDING_APPROVAL', rejection_reason = NULL, updated_at = now()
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
    { method: "patch", path: "/api/chemists/:id", access: protectedFor(EDITORS), handlers: [updateChemist] },
    { method: "post", path: "/api/chemists/:id/resubmit-pin", access: protectedFor(MR_ONLY), handlers: [resubmitPin] },
    { method: "patch", path: "/api/chemists/:id/status", access: protectedFor(STATUS_CHANGERS), handlers: [changeStatus] },
  ];
}
