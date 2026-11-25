import type { Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { logger } from "./logger.ts";

const MAX_PAYLOAD_BYTES = 4096;
const AUTH_TIMEOUT_MS = 5_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_MISSED_PONGS = 2;

export const WS_CLOSE = {
  GOING_AWAY: 1001,
  POLICY_VIOLATION: 1008,
} as const;

type SocketState = {
  authenticated: boolean;
  missedPongs: number;
};

export type RealtimeServer = {
  wss: WebSocketServer;
  close: () => Promise<void>;
};

/**
 * Web-dashboard-only WebSocket server sharing the Express HTTP server.
 * Mobile clients must never connect here.
 */
export function attachWebSocketServer(server: Server, allowedOrigin: string): RealtimeServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  const states = new WeakMap<WebSocket, SocketState>();

  server.on("upgrade", (req, socket, head) => {
    if (req.headers.origin !== allowedOrigin) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws) => {
    const state: SocketState = { authenticated: false, missedPongs: 0 };
    states.set(ws, state);

    const authTimer = setTimeout(() => {
      if (!state.authenticated) {
        ws.close(WS_CLOSE.POLICY_VIOLATION, "AUTH_TIMEOUT");
      }
    }, AUTH_TIMEOUT_MS);

    ws.on("pong", () => {
      state.missedPongs = 0;
    });

    ws.on("message", () => {
      // First-frame JWT verification is not wired yet, so every socket fails closed.
      if (!state.authenticated) {
        ws.close(WS_CLOSE.POLICY_VIOLATION, "UNAUTHENTICATED");
      }
    });

    ws.on("error", (err) => {
      logger.warn({ err }, "websocket error");
    });

    ws.on("close", () => {
      clearTimeout(authTimer);
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const state = states.get(ws);
      if (!state) continue;
      if (state.missedPongs >= MAX_MISSED_PONGS) {
        ws.terminate();
        continue;
      }
      state.missedPongs += 1;
      ws.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  const close = () =>
    new Promise<void>((resolve) => {
      clearInterval(heartbeat);
      for (const ws of wss.clients) {
        ws.close(WS_CLOSE.GOING_AWAY, "SERVER_SHUTDOWN");
      }
      wss.close(() => resolve());
    });

  return { wss, close };
}
