import {
  CREATABLE_CHILD_ROLE,
  CreateUserRequestSchema,
  ListUsersQuerySchema,
  UpdateUserStatusRequestSchema,
  UserIdParamsSchema,
  type CreateUserResponse,
  type ListUsersResponse,
  type Role,
  type UserStatus,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import { generateTemporaryPassword, hashPassword } from "../auth/password.ts";
import type { Sessions } from "../db/session.ts";
import { isPgError, type DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import type { EmailService } from "../services/email.ts";
import { SAFE_USER_COLUMNS, toSafeUser, type SafeUserRow } from "./safe-user.ts";
import { likeContains } from "./territory-common.ts";

export type UserRouteDeps = {
  sessions: Sessions;
  email: EmailService;
  appLoginUrl: string;
};

const MANAGER_ROLES: readonly Role[] = ["CEO", "SENIOR_MANAGER", "RBM", "ASM"];

/** Seniority for the suspension lock: a status set by a higher tier cannot be undone by a lower one. */
const ROLE_RANK: Readonly<Record<Role, number>> = { MR: 1, ASM: 2, RBM: 3, SENIOR_MANAGER: 4, CEO: 5 };

async function isAncestor(client: DbClient, ancestorId: string, descendantId: string): Promise<boolean> {
  const { rows } = await client.query(
    "SELECT 1 FROM public.user_hierarchy_closure WHERE ancestor_id = $1 AND descendant_id = $2 AND depth > 0",
    [ancestorId, descendantId],
  );
  return rows.length > 0;
}

export function userRoutes(deps: UserRouteDeps): RouteSpec[] {
  const { sessions } = deps;

  const createUser: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(CreateUserRequestSchema, req.body);
    const childRole = CREATABLE_CHILD_ROLE[actor.role];
    if (!childRole) throw new HttpError(403, "FORBIDDEN");

    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);

    let row: SafeUserRow | undefined;
    try {
      // Fields are picked explicitly; role and manager_id come from the verified caller, never the body.
      row = await sessions.withActorAdminSession(actor, async (client) => {
        const { rows } = await client.query<SafeUserRow>(
          `INSERT INTO public.users (full_name, email, phone, role, manager_id, password_hash, must_change_password)
           VALUES ($1, $2, $3, $4, $5, $6, true)
           RETURNING ${SAFE_USER_COLUMNS}`,
          [body.full_name, body.email, body.phone, childRole, actor.userId, passwordHash],
        );
        return rows[0];
      });
    } catch (err) {
      if (isPgError(err, "23505")) throw new HttpError(409, "EMAIL_ALREADY_EXISTS");
      throw err;
    }
    if (!row) throw new Error("INSERT ... RETURNING produced no row");

    const emailDelivery = await deps.email.sendWelcomeEmail({
      to: row.email,
      fullName: row.full_name,
      employeeCode: row.employee_code,
      role: row.role,
      temporaryPassword,
      loginUrl: deps.appLoginUrl,
    });

    // The credential is returned only when email could not carry it; once delivered, the API never echoes it.
    const response: CreateUserResponse = {
      user: toSafeUser(row),
      ...(emailDelivery.sent ? {} : { temporary_password: temporaryPassword }),
      email_delivery: emailDelivery,
    };
    res.set("Cache-Control", "no-store");
    res.status(201).json(response);
  };

  /** RLS (users_request_select) scopes rows to the caller's subtree plus their management chain. */
  const listUsers: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListUsersQuerySchema, req.query);

    const rows = await sessions.withSession(userId, role, async (client) => {
      const result = await client.query<SafeUserRow>(
        `SELECT ${SAFE_USER_COLUMNS}
         FROM public.users
         WHERE ($1::uuid IS NULL OR id > $1::uuid)
           AND ($2::text IS NULL OR full_name ILIKE $2 OR email ILIKE $2 OR employee_code ILIKE $2)
         ORDER BY id
         LIMIT $3`,
        [query.cursor ?? null, query.search ? likeContains(query.search) : null, query.limit + 1],
      );
      return result.rows;
    });

    const page = rows.slice(0, query.limit);
    const response: ListUsersResponse = {
      items: page.map(toSafeUser),
      next_cursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
    res.status(200).json(response);
  };

  const updateStatus: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(UserIdParamsSchema, req.params);
    const { status } = parseInput(UpdateUserStatusRequestSchema, req.body);
    if (id === actor.userId) throw new HttpError(403, "CANNOT_MODIFY_SELF");
    if (status === "EXITED" && ROLE_RANK[actor.role] < ROLE_RANK.RBM) {
      throw new HttpError(403, "EXIT_REQUIRES_HIGHER_ROLE", {
        message: "Only RBM or above can mark an MR as exited. You can suspend the MR instead.",
      });
    }

    const row = await sessions.withActorAdminSession(actor, async (client) => {
      const { rows: targets } = await client.query<{
        role: Role;
        status: UserStatus;
        manager_id: string | null;
        status_changed_by_role: Role | null;
      }>("SELECT role, status, manager_id, status_changed_by_role FROM public.users WHERE id = $1 FOR UPDATE", [id]);
      const target = targets[0];

      // Suspend / reactivate is the direct manager's call; an exit may come from anyone above the user in the hierarchy.
      const inScope =
        actor.role === "CEO" ||
        target?.manager_id === actor.userId ||
        (status === "EXITED" && target !== undefined && (await isAncestor(client, actor.userId, id)));
      // Non-CEO callers get the same 403 for "not yours" and "does not exist" (no IDOR oracle).
      if (!inScope) throw new HttpError(403, "NOT_DIRECT_MANAGER");
      if (!target) throw new HttpError(404, "NOT_FOUND");
      if (target.role === "CEO") throw new HttpError(403, "CANNOT_MODIFY_CEO");
      if (target.status === "EXITED" && status !== "EXITED") throw new HttpError(409, "USER_ALREADY_EXITED");

      // A suspension placed by a more senior tier is theirs to lift: an ASM cannot reactivate an MR the CEO suspended.
      const setterRank = target.status_changed_by_role ? ROLE_RANK[target.status_changed_by_role] : 0;
      if (target.status === "SUSPENDED" && status === "ACTIVE" && ROLE_RANK[actor.role] < setterRank) {
        throw new HttpError(403, "SUSPENDED_BY_HIGHER_AUTHORITY");
      }
      // Stamp on a real status change, and when a more senior tier re-affirms an existing suspension (it takes over the lock).
      const stamp = target.status !== status || (status === "SUSPENDED" && ROLE_RANK[actor.role] > setterRank);

      const { rows } = await client.query<SafeUserRow>(
        `UPDATE public.users
         SET status = $2::public.user_status,
             status_changed_at = CASE WHEN status = $2::public.user_status THEN status_changed_at ELSE now() END,
             status_changed_by = CASE WHEN $3::boolean THEN $4::uuid ELSE status_changed_by END,
             status_changed_by_role = CASE WHEN $3::boolean THEN $5::public.user_role ELSE status_changed_by_role END,
             updated_at = now()
         WHERE id = $1
         RETURNING ${SAFE_USER_COLUMNS}`,
        [id, status, stamp, actor.userId, actor.role],
      );
      // An exited MR's Areas go back to "Needs MR" at once; the assignment history (and every visit) stays.
      if (status === "EXITED") {
        await client.query(
          "UPDATE public.area_assignments SET unassigned_at = now(), unassigned_by = $2 WHERE mr_user_id = $1 AND unassigned_at IS NULL",
          [id, actor.userId],
        );
      }
      return rows[0];
    });
    if (!row) throw new Error("UPDATE ... RETURNING produced no row");
    res.status(200).json({ user: toSafeUser(row) });
  };

  return [
    { method: "post", path: "/api/users", access: { kind: "protected", roles: MANAGER_ROLES }, handlers: [createUser] },
    { method: "get", path: "/api/users", access: { kind: "protected", roles: ALL_ROLES }, handlers: [listUsers] },
    {
      method: "patch",
      path: "/api/users/:id/status",
      access: { kind: "protected", roles: MANAGER_ROLES },
      handlers: [updateStatus],
    },
  ];
}
