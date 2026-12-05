import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import {
  WS_CLOSE_CODES,
  WS_ENDPOINT_PATH,
  WsClientMessageSchema,
  type Role,
  type WsServerMessage,
} from "@dravya/shared";
import { WebSocket, WebSocketServer } from "ws";
import type { JwtService } from "./auth/jwt.ts";
import type { Sessions } from "./db/session.ts";
import { HttpError } from "./http/errors.ts";
import { logger } from "./logger.ts";
import type { LiveHub } from "./realtime/live-hub.ts";
import { loadThresholds, visibleMrs } from "./realtime/queries.ts";
import type { LiveEvent } from "./realtime/types.ts";

/** Security rule 10 limits. */
export const WS_LIMITS = {
  maxPayloadBytes: 4096,
  authTimeoutMs: 5_000,
  maxSocketsPerUser: 3,
  maxMessagesPerMinute: 10,
  heartbeatIntervalMs: 30_000,
  maxMissedPongs: 2,
  maxBufferedBytes: 65_536,
} as const;

const RATE_WINDOW_MS = 60_000;
const SHUTDOWN_DRAIN_MS = 2_000;
/** setTimeout cannot exceed 2^31 - 1 ms. */
const MAX_TIMER_MS = 2_147_000_000;

/** Only managers watch the map; an MR never opens a socket (mobile uses REST + the sync outbox). */
const VIEWER_ROLES: ReadonlySet<Role> = new Set<Role>(["ASM", "RBM", "SENIOR_MANAGER", "CEO"]);
/** Joint-visit bell cards are a strict silo: never the CEO, never an MR. */
const BELL_ROLES: ReadonlySet<Role> = new Set<Role>(["ASM", "RBM", "SENIOR_MANAGER"]);
/** begin_session / JWT verdicts that terminate a socket for good. */
const FATAL_CODES: ReadonlySet<string> = new Set(["USER_SUSPENDED", "USER_EXITED", "ROLE_MISMATCH", "TOKEN_EXPIRED", "UNAUTHORIZED"]);

type Conn = {
  ws: WebSocket;
  userId: string | null;
  role: Role | null;
  expiresAtMs: number;
  missedPongs: number;
  awaitingPong: boolean;
  messageTimes: number[];
  /** First frame is being verified; any further frame before it settles is a protocol violation. */
  authenticating: boolean;
  authTimer: NodeJS.Timeout | undefined;
  expiryTimer: NodeJS.Timeout | undefined;
};

export type RealtimeDeps = {
  server: Server;
  allowedOrigin: string;
  jwt: JwtService;
  sessions: Sessions;
  hub: LiveHub;
  now?: () => number;
};

export type RealtimeServer = {
  wss: WebSocketServer;
  /** Authenticated sockets currently registered (for tests and metrics). */
  connectionCount: () => number;
  close: () => Promise<void>;
};

const rejectUpgrade = (socket: Duplex, status: number, text: string) => {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
};

/**
 * Web-dashboard-only WebSocket server sharing the Express HTTP server (single process, Railway/Render).
 *
 * Lifecycle: upgrade (path + Origin, no query string) -> first frame `{type:"auth", token}` within 5 s -> JWT +
 * live `status = 'ACTIVE'` / role check through `app.begin_session` -> `ready` + `snapshot` -> real-time pushes.
 * Every push is authorized again against the viewer's live subtree (`user_hierarchy_closure`), so a suspension,
 * role change or re-parenting takes effect on the very next event (and on the next heartbeat for idle sockets).
 */
export function attachWebSocketServer(deps: RealtimeDeps): RealtimeServer {
  const { server, allowedOrigin, jwt, sessions, hub } = deps;
  const now = deps.now ?? Date.now;
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_LIMITS.maxPayloadBytes });
  const conns = new Set<Conn>();
  const byUser = new Map<string, Set<Conn>>();
  let closing = false;

  /* ------------------------------------------------------------------------ */
  /* Helpers                                                                  */
  /* ------------------------------------------------------------------------ */

  const closeConn = (conn: Conn, code: number, reason: string) => {
    if (conn.ws.readyState === WebSocket.OPEN || conn.ws.readyState === WebSocket.CONNECTING) {
      conn.ws.close(code, reason);
    }
  };

  const send = (conn: Conn, message: WsServerMessage): boolean => {
    if (conn.ws.readyState !== WebSocket.OPEN) return false;
    // Slow consumer: never let a stalled dashboard tab pile up memory. It reconnects and re-snapshots.
    if (conn.ws.bufferedAmount > WS_LIMITS.maxBufferedBytes) {
      closeConn(conn, WS_CLOSE_CODES.TRY_AGAIN_LATER, "SLOW_CONSUMER");
      return false;
    }
    conn.ws.send(JSON.stringify(message));
    return true;
  };

  const register = (conn: Conn, userId: string, role: Role) => {
    conn.userId = userId;
    conn.role = role;
    let set = byUser.get(userId);
    if (!set) byUser.set(userId, (set = new Set()));
    set.add(conn);
  };

  const unregister = (conn: Conn) => {
    if (conn.userId) {
      const set = byUser.get(conn.userId);
      set?.delete(conn);
      if (set?.size === 0) byUser.delete(conn.userId);
    }
    conn.userId = null;
  };

  const armExpiry = (conn: Conn) => {
    clearTimeout(conn.expiryTimer);
    const remaining = Math.max(0, conn.expiresAtMs - now());
    conn.expiryTimer = setTimeout(() => closeConn(conn, WS_CLOSE_CODES.UNAUTHORIZED, "TOKEN_EXPIRED"), Math.min(remaining, MAX_TIMER_MS));
    conn.expiryTimer.unref();
  };

  const closeUser = (userId: string, code: string) => {
    for (const conn of [...(byUser.get(userId) ?? [])]) closeConn(conn, WS_CLOSE_CODES.UNAUTHORIZED, code);
  };

  /** Maps a verification failure to a close; anything unexpected is logged and treated as a transient error. */
  const failureCode = (err: unknown): string | null => {
    if (err instanceof HttpError && err.status === 401 && FATAL_CODES.has(err.code)) return err.code;
    return null;
  };

  /* ------------------------------------------------------------------------ */
  /* Authentication (first frame)                                             */
  /* ------------------------------------------------------------------------ */

  const authenticate = async (conn: Conn, token: string): Promise<void> => {
    let claims: ReturnType<JwtService["verifyWithExpiry"]>;
    try {
      claims = jwt.verifyWithExpiry(token);
    } catch (err) {
      closeConn(conn, WS_CLOSE_CODES.UNAUTHORIZED, failureCode(err) ?? "UNAUTHORIZED");
      return;
    }
    if (!VIEWER_ROLES.has(claims.role)) {
      closeConn(conn, WS_CLOSE_CODES.FORBIDDEN, "FORBIDDEN");
      return;
    }

    // Live status / role re-check (kill-switch) and the initial snapshot, in one RLS-scoped transaction.
    let snapshot: Awaited<ReturnType<typeof loadSnapshot>>;
    try {
      snapshot = await loadSnapshot(claims.userId, claims.role);
    } catch (err) {
      const code = failureCode(err);
      if (code) {
        closeConn(conn, WS_CLOSE_CODES.UNAUTHORIZED, code);
      } else {
        logger.error({ err }, "websocket handshake failed");
        closeConn(conn, WS_CLOSE_CODES.TRY_AGAIN_LATER, "TRY_AGAIN_LATER");
      }
      return;
    }
    if (conn.ws.readyState !== WebSocket.OPEN || closing) return;

    if (conn.userId !== null) {
      // A later `auth` frame only swaps in a fresh short-lived token for the same identity.
      if (conn.userId !== claims.userId || conn.role !== claims.role) {
        closeConn(conn, WS_CLOSE_CODES.UNAUTHORIZED, "ROLE_MISMATCH");
        return;
      }
      conn.expiresAtMs = claims.expiresAt.getTime();
      armExpiry(conn);
      return;
    }

    // Checked and registered in the same tick after the last await: concurrent handshakes cannot exceed the cap.
    if ((byUser.get(claims.userId)?.size ?? 0) >= WS_LIMITS.maxSocketsPerUser) {
      closeConn(conn, WS_CLOSE_CODES.TOO_MANY_CONNECTIONS, "TOO_MANY_CONNECTIONS");
      return;
    }
    register(conn, claims.userId, claims.role);
    clearTimeout(conn.authTimer);
    conn.expiresAtMs = claims.expiresAt.getTime();
    armExpiry(conn);

    send(conn, { type: "ready", user_id: claims.userId, role: claims.role, expires_at: claims.expiresAt.toISOString() });
    send(conn, { type: "snapshot", items: snapshot });
  };

  async function loadSnapshot(userId: string, role: Role) {
    const { mrs, thresholds } = await sessions.withSession(userId, role, async (client) => ({
      mrs: await visibleMrs(client, null),
      thresholds: await loadThresholds(client),
    }));
    hub.store.setThresholds(thresholds);
    return hub.pinsFor(mrs);
  }

  /* ------------------------------------------------------------------------ */
  /* Fan-out                                                                  */
  /* ------------------------------------------------------------------------ */

  /**
   * One query for every connected viewer: live status + role (the kill-switch, same verdicts as `begin_session`) and,
   * when `mrUserId` is given, whether that MR is in the viewer's subtree. `user_hierarchy_closure` already makes the
   * CEO an ancestor of everyone, so company-wide visibility needs no special case. Runs as app_admin (userless), so the
   * cost per event is one short transaction instead of one per connected viewer.
   */
  type ViewerVerdict = { fatal: string | null; visible: boolean };
  const checkViewers = async (viewers: ReadonlyMap<string, Role>, mrUserId: string | null): Promise<Map<string, ViewerVerdict>> => {
    const rows = await sessions.withAdminSession(async (client) => {
      const result = await client.query<{ user_id: string; status: string | null; role: string | null; visible: boolean }>(
        `SELECT v.id AS user_id, u.status::text AS status, u.role::text AS role,
                EXISTS (
                  SELECT 1 FROM public.user_hierarchy_closure AS c
                  WHERE c.ancestor_id = v.id AND c.descendant_id = $2::uuid
                ) AS visible
         FROM unnest($1::uuid[]) AS v(id)
         LEFT JOIN public.users AS u ON u.id = v.id`,
        [[...viewers.keys()], mrUserId],
      );
      return result.rows;
    });

    const verdicts = new Map<string, ViewerVerdict>();
    for (const row of rows) {
      const expectedRole = viewers.get(row.user_id);
      let fatal: string | null = null;
      if (row.status === null || row.status === "EXITED") fatal = "USER_EXITED";
      else if (row.status !== "ACTIVE") fatal = "USER_SUSPENDED";
      else if (row.role !== expectedRole) fatal = "ROLE_MISMATCH";
      verdicts.set(row.user_id, { fatal, visible: fatal === null && row.visible === true });
    }
    return verdicts;
  };

  const viewersOf = (eligible: (role: Role) => boolean): Map<string, Role> => {
    const viewers = new Map<string, Role>();
    for (const [userId, userConns] of byUser) {
      const role = [...userConns][0]?.role;
      if (role && eligible(role)) viewers.set(userId, role);
    }
    return viewers;
  };

  const messageFor = (event: LiveEvent): WsServerMessage => {
    switch (event.kind) {
      case "position":
        return { type: "mr_position", pin: event.pin };
      case "alert":
        return event.alert.alert_type === "RED_ALERT"
          ? { type: "alert_red", alert: event.alert }
          : { type: "alert_yellow", alert: event.alert };
      case "bell_card":
        return { type: "bell_card_created", card: event.card };
    }
  };

  const fanOut = async (event: LiveEvent): Promise<void> => {
    if (byUser.size === 0) return;
    const message = messageFor(event);
    const viewers = viewersOf((role) => event.kind !== "bell_card" || BELL_ROLES.has(role));
    if (viewers.size === 0) return;

    let verdicts: Map<string, ViewerVerdict>;
    try {
      verdicts = await checkViewers(viewers, event.mrUserId);
    } catch (err) {
      logger.error({ err }, "websocket fan-out authorization failed");
      return;
    }

    for (const userId of viewers.keys()) {
      const verdict = verdicts.get(userId) ?? { fatal: "USER_EXITED", visible: false };
      if (verdict.fatal) {
        closeUser(userId, verdict.fatal);
        continue;
      }
      if (!verdict.visible) continue;
      for (const conn of [...(byUser.get(userId) ?? [])]) {
        // Never push after the token ran out, even if the expiry timer has not fired yet.
        if (conn.expiresAtMs <= now()) closeConn(conn, WS_CLOSE_CODES.UNAUTHORIZED, "TOKEN_EXPIRED");
        else send(conn, message);
      }
    }
  };

  const unsubscribe = hub.subscribe((event) => void fanOut(event).catch((err) => logger.error({ err }, "websocket fan-out failed")));

  /* ------------------------------------------------------------------------ */
  /* Upgrade + connection lifecycle                                           */
  /* ------------------------------------------------------------------------ */

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (closing) return rejectUpgrade(socket, 503, "Service Unavailable");

    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== WS_ENDPOINT_PATH) return rejectUpgrade(socket, 404, "Not Found");
    // Credentials never travel in the URL: any query string is refused outright.
    if (url.search !== "") return rejectUpgrade(socket, 400, "Bad Request");
    if (req.headers.origin !== allowedOrigin) return rejectUpgrade(socket, 403, "Forbidden");

    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  wss.on("connection", (ws: WebSocket) => {
    const conn: Conn = {
      ws,
      userId: null,
      role: null,
      expiresAtMs: 0,
      missedPongs: 0,
      awaitingPong: false,
      messageTimes: [],
      authenticating: false,
      authTimer: undefined,
      expiryTimer: undefined,
    };
    conns.add(conn);

    conn.authTimer = setTimeout(() => {
      if (conn.userId === null) closeConn(conn, WS_CLOSE_CODES.POLICY_VIOLATION, "AUTH_TIMEOUT");
    }, WS_LIMITS.authTimeoutMs);

    ws.on("pong", () => {
      conn.awaitingPong = false;
      conn.missedPongs = 0;
    });

    ws.on("message", (data, isBinary) => {
      // Sliding one-minute window: the 11th frame inside it ends the session.
      const at = now();
      conn.messageTimes = conn.messageTimes.filter((t) => at - t < RATE_WINDOW_MS);
      conn.messageTimes.push(at);
      if (conn.messageTimes.length > WS_LIMITS.maxMessagesPerMinute) {
        closeConn(conn, WS_CLOSE_CODES.POLICY_VIOLATION, "RATE_LIMITED");
        return;
      }
      if (isBinary) {
        closeConn(conn, WS_CLOSE_CODES.UNSUPPORTED_DATA, "UNSUPPORTED_DATA");
        return;
      }

      let parsed: ReturnType<typeof WsClientMessageSchema.safeParse>;
      try {
        parsed = WsClientMessageSchema.safeParse(JSON.parse(data.toString()));
      } catch {
        closeConn(conn, WS_CLOSE_CODES.POLICY_VIOLATION, "BAD_MESSAGE");
        return;
      }
      if (!parsed.success) {
        closeConn(conn, WS_CLOSE_CODES.POLICY_VIOLATION, "BAD_MESSAGE");
        return;
      }

      if (conn.authenticating) {
        closeConn(conn, WS_CLOSE_CODES.POLICY_VIOLATION, "BAD_MESSAGE");
        return;
      }
      conn.authenticating = true;
      void authenticate(conn, parsed.data.token)
        .catch((err) => {
          logger.error({ err }, "websocket authentication crashed");
          closeConn(conn, WS_CLOSE_CODES.TRY_AGAIN_LATER, "TRY_AGAIN_LATER");
        })
        .finally(() => {
          conn.authenticating = false;
        });
    });

    ws.on("error", (err) => {
      logger.warn({ err }, "websocket error");
    });

    ws.on("close", () => {
      clearTimeout(conn.authTimer);
      clearTimeout(conn.expiryTimer);
      unregister(conn);
      conns.delete(conn);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Heartbeat                                                                */
  /* ------------------------------------------------------------------------ */

  let revalidating = false;
  const heartbeat = setInterval(() => {
    for (const conn of conns) {
      if (conn.awaitingPong) {
        conn.missedPongs += 1;
        if (conn.missedPongs >= WS_LIMITS.maxMissedPongs) {
          conn.ws.terminate();
          continue;
        }
      }
      if (conn.ws.readyState === WebSocket.OPEN) {
        conn.awaitingPong = true;
        conn.ws.ping();
      }
    }

    // Idle sockets still honour the kill-switch: re-verify every distinct viewer once per beat, in one query.
    if (revalidating || byUser.size === 0) return;
    revalidating = true;
    void checkViewers(viewersOf(() => true), null)
      .then((verdicts) => {
        for (const [userId, verdict] of verdicts) if (verdict.fatal) closeUser(userId, verdict.fatal);
      })
      .catch((err) => logger.warn({ err }, "websocket revalidation failed"))
      .finally(() => {
        revalidating = false;
      });
  }, WS_LIMITS.heartbeatIntervalMs);
  heartbeat.unref();

  /* ------------------------------------------------------------------------ */
  /* Shutdown                                                                 */
  /* ------------------------------------------------------------------------ */

  const close = async (): Promise<void> => {
    closing = true;
    clearInterval(heartbeat);
    unsubscribe();

    const drained = new Promise<void>((resolve) => {
      if (wss.clients.size === 0) return resolve();
      const check = setInterval(() => {
        if (wss.clients.size === 0) {
          clearInterval(check);
          resolve();
        }
      }, 50);
      check.unref();
    });

    for (const ws of wss.clients) ws.close(WS_CLOSE_CODES.GOING_AWAY, "SERVER_SHUTDOWN");
    await Promise.race([drained, new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_DRAIN_MS).unref())]);
    for (const ws of wss.clients) ws.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  };

  return { wss, connectionCount: () => byUser.size === 0 ? 0 : [...byUser.values()].reduce((n, s) => n + s.size, 0), close };
}
