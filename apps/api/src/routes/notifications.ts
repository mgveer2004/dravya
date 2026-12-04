import {
  ListNotificationsQuerySchema,
  MarkNotificationReadRequestSchema,
  NotificationIdParamsSchema,
  ReadAllNotificationsRequestSchema,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { toPage } from "./territory-common.ts";

export type NotificationDeps = { sessions: Sessions };

type NotificationRow = {
  id: string;
  type: string;
  title: string;
  body: string;
  metadata: Record<string, unknown>;
  read_at: Date | string | null;
  created_at: Date | string;
};
const NOTIFICATION_COLUMNS = "n.id, n.type, n.title, n.body, n.metadata, n.read_at, n.created_at";

/**
 * Every query is scoped by RLS to `user_id = caller`; a notification id that belongs to someone else
 * is indistinguishable from one that does not exist (404). Rows are created only by database
 * triggers and the month-end job, so there is deliberately no create route.
 */
export function notificationRoutes(deps: NotificationDeps): RouteSpec[] {
  const { sessions } = deps;

  const listNotifications: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListNotificationsQuerySchema, req.query);

    const result = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<NotificationRow>(
        `SELECT ${NOTIFICATION_COLUMNS}
         FROM public.notifications AS n
         WHERE n.user_id = $4::uuid
           AND ($1::text IS NULL OR (n.read_at IS NULL) = ($1::text = 'true'))
           AND ($2::uuid IS NULL OR (n.created_at, n.id) < (SELECT x.created_at, x.id FROM public.notifications AS x WHERE x.id = $2::uuid AND x.user_id = $4::uuid))
         ORDER BY n.created_at DESC, n.id DESC
         LIMIT $3`,
        [query.unread ?? null, query.cursor ?? null, query.limit + 1, userId],
      );
      const unread = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM public.notifications WHERE user_id = $1 AND read_at IS NULL",
        [userId],
      );
      return { page: toPage(rows, query.limit), unread: unread.rows[0]?.count ?? 0 };
    });
    res.status(200).json({ items: result.page.items, next_cursor: result.page.next_cursor, unread_count: result.unread });
  };

  const markRead: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { id } = parseInput(NotificationIdParamsSchema, req.params);
    parseInput(MarkNotificationReadRequestSchema, req.body ?? {});

    const row = await sessions.withSession(userId, role, async (client) => {
      // coalesce keeps the original read time, so marking twice is a harmless no-op.
      const { rows } = await client.query<NotificationRow>(
        `UPDATE public.notifications AS n SET read_at = coalesce(n.read_at, now())
         WHERE n.id = $1 AND n.user_id = $2
         RETURNING ${NOTIFICATION_COLUMNS}`,
        [id, userId],
      );
      return rows[0];
    });
    if (!row) throw new HttpError(404, "NOTIFICATION_NOT_FOUND");
    res.status(200).json({ notification: row });
  };

  const readAll: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    parseInput(ReadAllNotificationsRequestSchema, req.body ?? {});

    const updated = await sessions.withSession(userId, role, async (client) => {
      const { rowCount } = await client.query("UPDATE public.notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL", [userId]);
      return rowCount ?? 0;
    });
    res.status(200).json({ updated });
  };

  const access = { kind: "protected", roles: ALL_ROLES } as const;
  return [
    { method: "get", path: "/api/notifications", access, handlers: [listNotifications] },
    { method: "patch", path: "/api/notifications/:id/read", access, handlers: [markRead] },
    { method: "post", path: "/api/notifications/read-all", access, handlers: [readAll] },
  ];
}
