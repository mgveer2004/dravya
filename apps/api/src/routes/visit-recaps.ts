import {
  formatChemistAuditSummary,
  formatCoreVisitSummary,
  IdParamsSchema,
  VisitRecapsQuerySchema,
  type ChemistVisitRecapsResponse,
  type DoctorVisitRecapsResponse,
  type Role,
  type SummaryOptions,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import {
  chemistSummaryInput,
  doctorSummaryInput,
  isoOf,
  outcomeOf,
  type ChemistSummaryRow,
  type DoctorSummaryRow,
} from "./visit-summary-rows.ts";

export type VisitRecapDeps = { sessions: Sessions };

/**
 * Territory handover recaps: the last (at most 8) visits to one doctor / chemist by any MR, read through the
 * migration 0024 SECURITY DEFINER functions. The entity itself is first loaded under the caller's RLS, exactly as
 * GET /api/doctors/:id / GET /api/chemists/:id do, so an entity outside the caller's read scope is a 404.
 */

type EntityRow = { id: string; name: string; micro_area_name: string | null };
type RecapRowBase = { visit_id: string; occurred_at: Date | string; mr_user_id: string; mr_name: string };

/** Your own visit in 2nd person; anyone else's in 3rd person (named for a manager, neutral for another MR). */
const perspectiveOf = (caller: { userId: string; role: Role }, row: RecapRowBase): SummaryOptions => {
  if (caller.role === "MR") return row.mr_user_id === caller.userId ? { perspective: "MR" } : { perspective: "MANAGER", mrName: "Another MR" };
  return { perspective: "MANAGER", mrName: row.mr_name };
};

export function visitRecapRoutes(deps: VisitRecapDeps): RouteSpec[] {
  const { sessions } = deps;

  const doctorRecaps: RequestHandler = async (req, res) => {
    const caller = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const { limit } = parseInput(VisitRecapsQuerySchema, req.query);

    const body = await sessions.withSession(caller.userId, caller.role, async (client): Promise<DoctorVisitRecapsResponse> => {
      const { rows: found } = await client.query<EntityRow>(
        `SELECT d.id, d.full_name AS name, m.name AS micro_area_name
         FROM public.doctors AS d LEFT JOIN public.micro_areas AS m ON m.id = d.micro_area_id
         WHERE d.id = $1`,
        [id],
      );
      const doctor = found[0];
      if (!doctor) throw new HttpError(404, "DOCTOR_NOT_FOUND");
      const { rows } = await client.query<DoctorSummaryRow & RecapRowBase & { private_note: string | null }>(
        `SELECT r.visit_id, r.occurred_at, r.visit_status, r.dnm_reason_code, r.dnm_reason, r.time_spent, r.doctor_action,
                r.products_discussed, r.samples, r.pob_amount_inr, r.next_step, r.private_note, r.mr_user_id, r.mr_name
         FROM app.get_doctor_visit_recaps($1, $2) AS r`,
        [id, limit],
      );
      const recaps = rows.map((row) => ({
        visit_id: row.visit_id,
        occurred_at: isoOf(row.occurred_at),
        outcome: outcomeOf(row.visit_status),
        core_summary: formatCoreVisitSummary(doctorSummaryInput(row, doctor.name), perspectiveOf(caller, row)),
        private_note: row.private_note,
      }));
      return { doctor_id: doctor.id, doctor_name: doctor.name, micro_area_name: doctor.micro_area_name, total_returned: recaps.length, recaps };
    });
    res.status(200).json(body);
  };

  const chemistRecaps: RequestHandler = async (req, res) => {
    const caller = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const { limit } = parseInput(VisitRecapsQuerySchema, req.query);

    const body = await sessions.withSession(caller.userId, caller.role, async (client): Promise<ChemistVisitRecapsResponse> => {
      const { rows: found } = await client.query<EntityRow>(
        `SELECT c.id, c.name, m.name AS micro_area_name
         FROM public.chemists AS c LEFT JOIN public.micro_areas AS m ON m.id = c.micro_area_id
         WHERE c.id = $1`,
        [id],
      );
      const chemist = found[0];
      if (!chemist) throw new HttpError(404, "CHEMIST_NOT_FOUND");
      const { rows } = await client.query<ChemistSummaryRow & RecapRowBase>(
        `SELECT r.visit_id, r.occurred_at, r.visit_status, r.dnm_reason_code, r.dnm_reason, r.shelf_stocks, r.rcpa,
                r.pob_amount_inr, r.mr_user_id, r.mr_name
         FROM app.get_chemist_visit_recaps($1, $2) AS r`,
        [id, limit],
      );
      const recaps = rows.map((row) => ({
        visit_id: row.visit_id,
        occurred_at: isoOf(row.occurred_at),
        outcome: outcomeOf(row.visit_status),
        audit_summary: formatChemistAuditSummary(chemistSummaryInput(row, chemist.name), perspectiveOf(caller, row)),
      }));
      return { chemist_id: chemist.id, chemist_name: chemist.name, micro_area_name: chemist.micro_area_name, total_returned: recaps.length, recaps };
    });
    res.status(200).json(body);
  };

  return [
    { method: "get", path: "/api/doctors/:id/visit-recaps", access: { kind: "protected", roles: ALL_ROLES }, handlers: [doctorRecaps] },
    { method: "get", path: "/api/chemists/:id/visit-recaps", access: { kind: "protected", roles: ALL_ROLES }, handlers: [chemistRecaps] },
  ];
}
