import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";

/** TRD §6.6: every outbound push is post-commit, non-blocking and bounded by a 10 s timeout. */
export const PUSH_TIMEOUT_MS = 10_000;
const EXPO_PUSH_ENDPOINT = "https://exp.host/--/api/v2/push/send";

export type PushMessage = { to: string; title: string; body: string | null; data: Record<string, unknown> };

/** Delivers one message and returns the Expo ticket id; throws on any transport or provider failure. */
export type PushSender = (message: PushMessage, signal: AbortSignal) => Promise<string | null>;

export type QueuedPush = {
  notificationType: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
};

/**
 * Writes an EXPO_PUSH `notification_log` row for the caller's direct manager inside the caller's own request
 * transaction (RLS: the recipient must be in the caller's chain), so the push exists iff the decision commits.
 * The id is generated here because the request role cannot read back another user's log row.
 * Returns null when the caller has no active manager.
 */
export async function queueManagerPush(client: DbClient, actorId: string, push: QueuedPush): Promise<string | null> {
  const id = randomUUID();
  const { rowCount } = await client.query(
    `INSERT INTO public.notification_log (id, recipient_user_id, channel, notification_type, title, body, payload)
     SELECT $1, u.manager_id, 'EXPO_PUSH', $3, $4, $5, $6::jsonb
     FROM public.users AS u
     WHERE u.id = $2 AND u.manager_id IS NOT NULL`,
    [id, actorId, push.notificationType, push.title, push.body, JSON.stringify(push.payload)],
  );
  return rowCount === 1 ? id : null;
}

export interface PushService {
  /** Sends a committed QUEUED log row in the background. Never throws and never delays the response. */
  dispatch(notificationLogId: string): void;
  /** Resolves once every dispatch started so far has finished (graceful shutdown, tests). */
  settle(): Promise<void>;
}

type LogRow = { title: string; body: string | null; payload: Record<string, unknown>; push_token: string | null };

export function createPushService(options: {
  sessions: Sessions;
  logger: Logger;
  send?: PushSender;
  timeoutMs?: number;
}): PushService {
  const { sessions, logger } = options;
  const send = options.send ?? sendViaExpo;
  const timeoutMs = options.timeoutMs ?? PUSH_TIMEOUT_MS;
  const inFlight = new Set<Promise<void>>();

  const record = (id: string, outcome: { status: "SENT" | "FAILED"; ticketId?: string | null; error?: string }) =>
    sessions.withAdminSession((client) =>
      client.query(
        `UPDATE public.notification_log
         SET status = $2::text::public.notification_status, expo_ticket_id = $3, error_message = $4,
             attempt_count = attempt_count + 1, sent_at = CASE WHEN $2::text = 'SENT' THEN now() ELSE sent_at END
         WHERE id = $1 AND status = 'QUEUED'`,
        [id, outcome.status, outcome.ticketId ?? null, outcome.error ?? null],
      ),
    );

  async function run(id: string): Promise<void> {
    const row = await sessions.withAdminSession(async (client) => {
      const { rows } = await client.query<LogRow>(
        `SELECT l.title, l.body, l.payload, CASE WHEN r.status = 'ACTIVE' THEN r.push_token END AS push_token
         FROM public.notification_log AS l
         JOIN public.users AS r ON r.id = l.recipient_user_id
         WHERE l.id = $1 AND l.status = 'QUEUED' AND l.channel = 'EXPO_PUSH'`,
        [id],
      );
      return rows[0] ?? null;
    });
    if (!row) return;
    if (!row.push_token) {
      await record(id, { status: "FAILED", error: "NO_PUSH_TOKEN" });
      return;
    }
    try {
      const ticketId = await send({ to: row.push_token, title: row.title, body: row.body, data: row.payload }, AbortSignal.timeout(timeoutMs));
      await record(id, { status: "SENT", ticketId });
    } catch (err) {
      // Provider errors can echo the token; persist and log only the error class.
      const name = (err as { name?: unknown }).name;
      await record(id, { status: "FAILED", error: typeof name === "string" ? name.slice(0, 80) : "PUSH_FAILED" });
    }
  }

  return {
    dispatch(id) {
      const task = run(id).catch((err: unknown) => {
        const e = err as { name?: unknown; code?: unknown };
        logger.warn({ error: { name: e.name, code: e.code }, notificationLogId: id }, "push dispatch failed");
      });
      inFlight.add(task);
      void task.finally(() => inFlight.delete(task));
    },
    async settle() {
      while (inFlight.size > 0) await Promise.all([...inFlight]);
    },
  };
}

export async function sendViaExpo(message: PushMessage, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(EXPO_PUSH_ENDPOINT, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify([{ to: message.to, title: message.title, body: message.body, data: message.data, sound: "default" }]),
    signal,
  });
  if (!response.ok) {
    throw Object.assign(new Error("Expo push rejected the request"), { name: `ExpoHttp${response.status}` });
  }
  const json = (await response.json()) as { data?: Array<{ status?: string; id?: string; details?: { error?: string } }> };
  const ticket = json.data?.[0];
  if (ticket?.status !== "ok") {
    throw Object.assign(new Error("Expo push ticket error"), { name: ticket?.details?.error ?? "ExpoTicketError" });
  }
  return ticket.id ?? null;
}
