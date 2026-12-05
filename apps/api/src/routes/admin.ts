import { randomUUID } from "node:crypto";
import { ErasureRequestSchema, type ErasureResponse, type Role } from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";

export type AdminRouteDeps = { sessions: Sessions };

const CEO_ONLY: readonly Role[] = ["CEO"];

/** Closed literal statements: the entity type selects one, nothing from the request is ever spliced into SQL. */
const ERASURE = {
  DOCTOR: {
    delete: "DELETE FROM public.doctors WHERE id = $1 RETURNING id",
    resourceType: "doctor",
    notFound: "DOCTOR_NOT_FOUND",
  },
  CHEMIST: {
    delete: "DELETE FROM public.chemists WHERE id = $1 RETURNING id",
    resourceType: "chemist",
    notFound: "CHEMIST_NOT_FOUND",
  },
} as const;

export function adminRoutes(deps: AdminRouteDeps): RouteSpec[] {
  const { sessions } = deps;

  /**
   * DPDP Act 2023 right to erasure, executed synchronously (never cron-batched). The row is deleted and the cascade
   * (visits, questionnaires, consent, stock checks, ...) runs through the foreign keys' ON DELETE rules, and the
   * ERASURE_EXECUTED audit row commits in the SAME transaction: there is no state where data is gone but unlogged,
   * or logged but still present. The audit row keeps only the id, never the person's details.
   */
  const erase: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(ErasureRequestSchema, req.body);
    const plan = ERASURE[body.entity_type];

    const auditId = randomUUID();
    const erasedAt = new Date();

    await sessions.withActorAdminSession(actor, async (client) => {
      const { rows } = await client.query<{ id: string }>(plan.delete, [body.entity_id]);
      if (rows.length === 0) throw new HttpError(404, plan.notFound);

      // app_admin may INSERT into pii_access_audit but never read it back, so id and timestamp are set here.
      await client.query(
        `INSERT INTO public.pii_access_audit
           (id, created_at, actor_user_id, actor_role, action, resource_type, resource_id, row_count, request_filters, request_id)
         VALUES ($1, $2, $3, $4::public.user_role, 'ERASURE_EXECUTED'::public.pii_access_action, $5, $6, 1, $7::jsonb, $8)`,
        [
          auditId,
          erasedAt,
          actor.userId,
          actor.role,
          plan.resourceType,
          body.entity_id,
          JSON.stringify({ basis: "DPDP_ERASURE", entity_type: body.entity_type }),
          req.id ? String(req.id) : null,
        ],
      );
    });

    const response: ErasureResponse = {
      entity_type: body.entity_type,
      entity_id: body.entity_id,
      audit_id: auditId,
      erased_at: erasedAt.toISOString(),
    };
    res.set("Cache-Control", "no-store");
    res.status(200).json(response);
  };

  return [{ method: "post", path: "/api/admin/erasure", access: { kind: "protected", roles: CEO_ONLY }, handlers: [erase] }];
}
