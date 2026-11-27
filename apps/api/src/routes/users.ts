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
import { isPgError } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import type { EmailService } from "../services/email.ts";
import { SAFE_USER_COLUMNS, toSafeUser, type SafeUserRow } from "./safe-user.ts";

export type UserRouteDeps = {
  sessions: Sessions;
  email: EmailService;
  appLoginUrl: string;
};

const MANAGER_ROLES: readonly Role[] = ["CEO", "SENIOR_MANAGER", "RBM", "ASM"];

/** Escapes LIKE metacharacters so ?search= is always a literal substring match. */
const likeContains = (term: string) => `%${term.replace(/[\\%_]/g, "\\$&")}%`;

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

    const response: CreateUserResponse = {
      user: toSafeUser(row),
      temporary_password: temporaryPassword,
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

    const row = await sessions.withActorAdminSession(actor, async (client) => {
      const { rows: targets } = await client.query<{ role: Role; status: UserStatus; manager_id: string | null }>(
        "SELECT role, status, manager_id FROM public.users WHERE id = $1 FOR UPDATE",
        [id],
      );
      const target = targets[0];

      // Non-CEO callers get the same 403 for "not yours" and "does not exist" (no IDOR oracle).
      if (actor.role !== "CEO" && target?.manager_id !== actor.userId) throw new HttpError(403, "NOT_DIRECT_MANAGER");
      if (!target) throw new HttpError(404, "NOT_FOUND");
      if (target.role === "CEO") throw new HttpError(403, "CANNOT_MODIFY_CEO");
      if (target.status === "EXITED" && status !== "EXITED") throw new HttpError(409, "USER_ALREADY_EXITED");

      const { rows } = await client.query<SafeUserRow>(
        `UPDATE public.users
         SET status = $2::public.user_status,
             status_changed_at = CASE WHEN status = $2::public.user_status THEN status_changed_at ELSE now() END,
             updated_at = now()
         WHERE id = $1
         RETURNING ${SAFE_USER_COLUMNS}`,
        [id, status],
      );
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
