import { createServer } from "node:http";
import { createApp } from "./app.ts";
import { env } from "./env.ts";
import { logger } from "./logger.ts";
import { attachWebSocketServer } from "./ws.ts";

const SHUTDOWN_GRACE_MS = 10_000;

let listening = false;
let shuttingDown = false;

const app = createApp({ isReady: () => listening && !shuttingDown });
const server = createServer(app);
const realtime = attachWebSocketServer(server, env.WEB_ORIGIN);

server.listen(env.PORT, () => {
  listening = true;
  logger.info({ port: env.PORT, env: env.NODE_ENV }, "dravya api listening");
});

async function shutdown(reason: string, exitCode: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ reason }, "graceful shutdown started");

  const forceExit = setTimeout(() => {
    logger.error("graceful shutdown timed out; forcing exit");
    logger.flush();
    process.exit(1);
  }, SHUTDOWN_GRACE_MS);
  forceExit.unref();

  const httpClosed = new Promise<void>((resolve) => server.close(() => resolve()));
  await realtime.close();
  await httpClosed;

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
