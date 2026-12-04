import { ListAlertsQuerySchema, type AlertListResponse, type Role } from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { ALERT_SELECT, istDayEnd, istDayStart, toAlertItem, type AlertRow } from "../realtime/queries.ts";
import { likeContains, toPage, uuidCursor } from "./territory-common.ts";

export type AlertDeps = { sessions: Sessions };

const MANAGER_ROLES: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER", "CEO"];
/** DLP incidents are visible to these roles only (RLS enforces the same rule; this is the API-level mirror). */
const DLP_ROLES: ReadonlySet<Role> = new Set<Role>(["SENIOR_MANAGER", "CEO"]);

export function alertRoutes(deps: AlertDeps): RouteSpec[] {
  const { sessions } = deps;

  /**
   * Keyset (occurred_at DESC, id DESC) listing of the caller's subtree alerts. RLS (`alerts_request_select`) is the
   * authority for the subtree and for hiding DLP_INCIDENT; the predicates below repeat it as defence in depth.
   */
  const list: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListAlertsQuerySchema, req.query);
    const cursor = uuidCursor(query.cursor);
    const search = query.search ? likeContains(query.search) : null;
    const mayReadDlp = DLP_ROLES.has(role);

    if (query.type === "DLP_INCIDENT" && !mayReadDlp) throw new HttpError(403, "FORBIDDEN");

    const page = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<AlertRow>(
        `${ALERT_SELECT}
         WHERE a.subject_user_id IN (SELECT app.my_subtree_user_ids())
           AND (a.alert_type::text <> 'DLP_INCIDENT' OR $1::boolean)
           AND ($2::text IS NULL OR a.alert_type::text = $2::text)
           AND ($3::uuid IS NULL OR a.subject_user_id = $3::uuid)
           AND ($4::uuid IS NULL OR s.manager_id = $4::uuid)
           AND ($5::date IS NULL OR a.occurred_at >= ${istDayStart(5)})
           AND ($6::date IS NULL OR a.occurred_at < ${istDayEnd(6)})
           AND ($7::text IS NULL OR s.full_name ILIKE $7::text OR COALESCE(d.full_name, c.name) ILIKE $7::text)
           AND ($8::uuid IS NULL OR (a.occurred_at, a.id) < (SELECT x.occurred_at, x.id FROM public.field_alerts AS x WHERE x.id = $8::uuid))
         ORDER BY a.occurred_at DESC, a.id DESC
         LIMIT $9`,
        [mayReadDlp, query.type ?? null, query.mrId ?? null, query.asmId ?? null, query.from ?? null, query.to ?? null, search, cursor, query.limit + 1],
      );
      return toPage(rows, query.limit);
    });

    const body: AlertListResponse = { items: page.items.map(toAlertItem), nextCursor: page.next_cursor };
    res.status(200).json(body);
  };

  return [{ method: "get", path: "/api/alerts", access: { kind: "protected", roles: MANAGER_ROLES }, handlers: [list] }];
}
