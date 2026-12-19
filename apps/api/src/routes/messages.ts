import {
  DirectMessageListQuerySchema,
  DirectMessagePeerParamsSchema,
  MarkThreadReadRequestSchema,
  SendDirectMessageBodySchema,
  type DirectMessage,
  type DirectMessagePeer,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { toPage, translateDbError } from "./territory-common.ts";

export type MessageDeps = { sessions: Sessions };

const DM_ROLES: readonly Role[] = ["MR", "ASM"];

type MessageRow = Omit<DirectMessage, "read_at" | "created_at"> & {
  read_at: Date | string | null;
  created_at: Date | string;
};
const MESSAGE_COLUMNS = "m.id, m.sender_id, m.recipient_id, m.body, m.client_uuid, m.read_at, m.created_at";

/** Both directions of one conversation, in the shape of direct_messages_pair_created_idx. */
const SAME_PAIR = (alias: string) =>
  `least(${alias}.sender_id, ${alias}.recipient_id) = least($1::uuid, $2::uuid)
   AND greatest(${alias}.sender_id, ${alias}.recipient_id) = greatest($1::uuid, $2::uuid)`;

/** The caller's direct counterpart rule, shared by the thread list and the per-peer check (mirrors the 0025 INSERT policy). */
const DIRECT_PAIR = `((me.role = 'MR' AND p.role = 'ASM' AND p.id = me.manager_id)
  OR (me.role = 'ASM' AND p.role = 'MR' AND p.manager_id = me.id))`;

/**
 * Resolves `peerId` for the caller. A user the caller cannot see (another team: RLS on users), or one who is no
 * longer ACTIVE, is a 404; a visible user who is not the caller's direct MR <-> ASM counterpart is a 403.
 */
async function directPeer(client: DbClient, userId: string, peerId: string): Promise<DirectMessagePeer> {
  const { rows } = await client.query<DirectMessagePeer & { status: string; eligible: boolean }>(
    `SELECT p.id, p.full_name, p.role::text AS role, p.status::text AS status, ${DIRECT_PAIR} AS eligible
     FROM public.users AS p
     JOIN public.users AS me ON me.id = $2
     WHERE p.id = $1`,
    [peerId, userId],
  );
  const row = rows[0];
  if (!row || row.status !== "ACTIVE") throw new HttpError(404, "DM_PEER_NOT_FOUND");
  if (!row.eligible) throw new HttpError(403, "DM_PEER_NOT_ALLOWED");
  return { id: row.id, full_name: row.full_name, role: row.role };
}

/**
 * Online-only, text-only direct messages between an MR and their ASM. Every query runs as app_request under the
 * 0025 policies (MR / ASM sessions only, sender = caller, recipient-only read stamps), so the checks here are the
 * friendly error codes, not the security boundary. Nothing is written to notifications.
 */
export function messageRoutes(deps: MessageDeps): RouteSpec[] {
  const { sessions } = deps;

  const listThreads: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);

    const rows = await sessions.withSession(userId, role, async (client) => {
      const result = await client.query<{
        id: string;
        full_name: string;
        role: "MR" | "ASM";
        last_id: string | null;
        last_sender_id: string | null;
        last_body: string | null;
        last_created_at: Date | string | null;
        last_read_at: Date | string | null;
        unread_count: number;
      }>(
        `SELECT p.id, p.full_name, p.role::text AS role,
                lm.id AS last_id, lm.sender_id AS last_sender_id, lm.body AS last_body,
                lm.created_at AS last_created_at, lm.read_at AS last_read_at,
                (SELECT count(*)::int FROM public.direct_messages AS u
                 WHERE u.recipient_id = $1 AND u.sender_id = p.id AND u.read_at IS NULL) AS unread_count
         FROM public.users AS me
         JOIN public.users AS p ON p.status = 'ACTIVE' AND ${DIRECT_PAIR}
         LEFT JOIN LATERAL (
           SELECT m.id, m.sender_id, m.body, m.created_at, m.read_at
           FROM public.direct_messages AS m
           WHERE least(m.sender_id, m.recipient_id) = least($1::uuid, p.id)
             AND greatest(m.sender_id, m.recipient_id) = greatest($1::uuid, p.id)
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT 1
         ) AS lm ON true
         WHERE me.id = $1
         ORDER BY lm.created_at DESC NULLS LAST, p.full_name ASC, p.id ASC`,
        [userId],
      );
      return result.rows;
    });

    const items = rows.map((r) => ({
      peer: { id: r.id, full_name: r.full_name, role: r.role },
      last_message: r.last_id
        ? { id: r.last_id, sender_id: r.last_sender_id, body: r.last_body, created_at: r.last_created_at, read_at: r.last_read_at }
        : null,
      unread_count: r.unread_count,
    }));
    res.status(200).json({ items, total_unread_count: rows.reduce((sum, r) => sum + r.unread_count, 0) });
  };

  const listMessages: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { peerId } = parseInput(DirectMessagePeerParamsSchema, req.params);
    const query = parseInput(DirectMessageListQuerySchema, req.query);

    const result = await sessions.withSession(userId, role, async (client) => {
      const peer = await directPeer(client, userId, peerId);
      const { rows } = await client.query<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS}
         FROM public.direct_messages AS m
         WHERE ${SAME_PAIR("m")}
           AND ($3::uuid IS NULL OR (m.created_at, m.id) < (SELECT x.created_at, x.id FROM public.direct_messages AS x WHERE x.id = $3::uuid AND ${SAME_PAIR("x")}))
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT $4`,
        [userId, peerId, query.cursor ?? null, query.limit + 1],
      );
      return { peer, page: toPage(rows, query.limit) };
    });
    res.status(200).json({ peer: result.peer, items: result.page.items, next_cursor: result.page.next_cursor });
  };

  const sendMessage: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { peerId } = parseInput(DirectMessagePeerParamsSchema, req.params);
    const body = parseInput(SendDirectMessageBodySchema, req.body);

    const sent = await sessions
      .withSession(userId, role, async (client) => {
        await directPeer(client, userId, peerId);
        const { rows } = await client.query<MessageRow>(
          `INSERT INTO public.direct_messages AS m (sender_id, recipient_id, body, client_uuid)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (sender_id, client_uuid) WHERE client_uuid IS NOT NULL DO NOTHING
           RETURNING ${MESSAGE_COLUMNS}`,
          [userId, peerId, body.body, body.client_uuid ?? null],
        );
        if (rows[0]) return { status: 201, message: rows[0] };

        // Only reachable with a client_uuid: a retried send returns the original row, never a second one.
        const { rows: existing } = await client.query<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS} FROM public.direct_messages AS m WHERE m.sender_id = $1 AND m.client_uuid = $2`,
          [userId, body.client_uuid],
        );
        const original = existing[0];
        if (!original || original.recipient_id !== peerId) throw new HttpError(409, "DM_CLIENT_UUID_CONFLICT");
        return { status: 200, message: original };
      })
      .catch((err: unknown) => {
        throw translateDbError(err);
      });
    res.status(sent.status).json({ message: sent.message });
  };

  const markRead: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { peerId } = parseInput(DirectMessagePeerParamsSchema, req.params);
    parseInput(MarkThreadReadRequestSchema, req.body ?? {});

    const result = await sessions.withSession(userId, role, async (client) => {
      await directPeer(client, userId, peerId);
      const { rows } = await client.query<{ updated_count: number; read_at: Date | string }>(
        `WITH stamped AS (
           UPDATE public.direct_messages SET read_at = now()
           WHERE sender_id = $1 AND recipient_id = $2 AND read_at IS NULL
           RETURNING 1
         )
         SELECT count(*)::int AS updated_count, now() AS read_at FROM stamped`,
        [peerId, userId],
      );
      return rows[0]!;
    });
    res.status(200).json({ updated_count: result.updated_count, read_at: result.read_at });
  };

  const access = { kind: "protected", roles: DM_ROLES } as const;
  return [
    { method: "get", path: "/api/messages/threads", access, handlers: [listThreads] },
    { method: "get", path: "/api/messages/threads/:peerId", access, handlers: [listMessages] },
    { method: "post", path: "/api/messages/threads/:peerId", access, handlers: [sendMessage] },
    { method: "post", path: "/api/messages/threads/:peerId/read", access, handlers: [markRead] },
  ];
}
