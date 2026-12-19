import { databaseUrls, jointVisitConfig, loadEnv } from "./config/env.ts";
import { createServer } from "node:http";
import pg from "pg";
import { createApp } from "./app.ts";
import { createJwtService } from "./auth/jwt.ts";
import { bootCheck, BootCheckError, leastPrivilegeLoginFailures } from "./db/boot-check.ts";
import { pgConnectionParams } from "./db/connection.ts";
import { asDb, createRuntimePools, probeTls } from "./db/pool.ts";
import { createSessions } from "./db/session.ts";
import type { DbClient } from "./db/types.ts";
import { logger } from "./logger.ts";
import { createLiveHub } from "./realtime/live-hub.ts";
import { createEmailService } from "./services/email.ts";
import { closeStaleOpenRoutes, startRouteAutoCloseScheduler } from "./services/route-auto-close.ts";
import { recomputeAllScores } from "./services/scoring-engine.ts";
import { startDailyScoreRecompute } from "./services/scoring-scheduler.ts";
import { attachWebSocketServer } from "./ws.ts";

const SHUTDOWN_GRACE_MS = 10_000;

const env = loadEnv();
const database = databaseUrls(env);
const pools = createRuntimePools({ request: database.request, admin: database.admin });

// Fail closed: the port is never bound unless TLS, forced RLS, and the closed API surface all hold.
try {
  await bootCheck({
    db: asDb(pools.request, "request"),
    probeTls: () => probeTls(pools.request),
    requireLeastPrivilegeLogin: database.leastPrivilege,
  });
  if (database.leastPrivilege) {
    const adminFailures = await leastPrivilegeLoginFailures(asDb(pools.admin, "admin"), "admin");
    if (adminFailures.length > 0) throw new BootCheckError(adminFailures);
  } else {
    logger.warn("single DATABASE_URL in use: the API logs in as a privileged role (set DATABASE_URL_REQUEST / DATABASE_URL_ADMIN)");
  }
  logger.info(
    "boot check passed: TLS 1.3, forced RLS on every public table, Supabase API roles closed, least-privilege logins verified",
  );
} catch (err) {
  logger.fatal({ err }, "boot check failed; refusing to start");
  logger.flush();
  await pools.end().catch(() => undefined);
  process.exit(1);
}

const email = createEmailService(
  {
    from: env.EMAIL_FROM,
    resendApiKey: env.RESEND_API_KEY,
    smtp: env.SMTP_HOST
      ? { host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE, user: env.SMTP_USER, pass: env.SMTP_PASS }
      : undefined,
  },
  logger,
);
if (email.mode === "dev_noop" && env.NODE_ENV === "production") {
  logger.warn("no email provider configured in production; welcome emails will not be delivered");
}

let listening = false;
let hydrated = false;
let shuttingDown = false;

const sessions = createSessions({ request: asDb(pools.request, "request"), admin: asDb(pools.admin, "admin") });
const jwt = createJwtService(env.JWT_SECRET);
const liveHub = createLiveHub({ sessions });

const app = createApp({
  sessions,
  jwt,
  email,
  // `GET /ready` stays 503 until the in-memory live positions are loaded from `location_pings WHERE is_latest`.
  readiness: { isReady: () => listening && hydrated && !shuttingDown },
  config: { webOrigin: env.WEB_ORIGIN, appLoginUrl: env.APP_LOGIN_URL, jointVisit: jointVisitConfig(env) },
  liveHub,
});
const server = createServer(app);
const realtime = attachWebSocketServer({ server, allowedOrigin: env.WEB_ORIGIN, jwt, sessions, hub: liveHub });

server.listen(env.PORT, () => {
  listening = true;
  logger.info({ port: env.PORT, env: env.NODE_ENV, email: email.mode }, "dravya api listening");
});

// Cold start: /health answers immediately, /ready flips only once today's latest positions are hydrated. An empty
// map after a restart would read as "everyone is offline", so a failed hydration restarts the process instead.
try {
  await liveHub.hydrate();
  hydrated = true;
} catch (err) {
  logger.fatal({ err }, "live position hydration failed; refusing to serve");
  logger.flush();
  process.exit(1);
}

/** A dedicated session, not a pool slot, so the advisory lock stays put while scoring uses the admin pool. */
async function connectScoreLock(): Promise<DbClient> {
  const client = new pg.Client({
    ...pgConnectionParams(database.admin, "6543"),
    connectionTimeoutMillis: 5_000,
    application_name: "dravya-api-score-lock",
  });
  try {
    await client.connect();
  } catch (err) {
    void client.end().catch(() => undefined);
    throw err;
  }
  return {
    async query(text, params) {
      const result = await client.query(text, params as unknown[] | undefined);
      return { rows: result.rows as never[], rowCount: result.rowCount };
    },
    release() {
      void client.end().catch((err: unknown) => {
        logger.error({ err }, "score recompute lock connection close failed");
      });
    },
  };
}

const scoringScheduler = startDailyScoreRecompute({
  nodeEnv: env.NODE_ENV,
  connectLock: connectScoreLock,
  recompute: () => recomputeAllScores((fn) => sessions.withAdminSession(fn)),
  logger,
});

const routeAutoClose = startRouteAutoCloseScheduler({
  nodeEnv: env.NODE_ENV,
  closeStale: (now) => sessions.withAdminSession((client) => closeStaleOpenRoutes(client, now)),
  logger,
});

async function shutdown(reason: string, exitCode: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  routeAutoClose.stop();
  scoringScheduler.stop();
  logger.info({ reason }, "graceful shutdown started");

  const forceExit = setTimeout(() => {
    logger.error("graceful shutdown timed out; forcing exit");
    logger.flush();
    process.exit(1);
  }, SHUTDOWN_GRACE_MS);
  forceExit.unref();

  const httpClosed = new Promise<void>((resolve) => server.close(() => resolve()));
  await realtime.close(); // 1001 Going Away to every open socket
  liveHub.close();
  await httpClosed;
  await pools.end();

  logger.info("graceful shutdown complete");
  logger.flush();
  process.exit(exitCode);
}

process.on("SIGTERM", () => void shutdown("SIGTERM", 0));
process.on("SIGINT", () => void shutdown("SIGINT", 0));

process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "unhandled promise rejection");
});

process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "uncaught exception");
  void shutdown("uncaughtException", 1);
});
