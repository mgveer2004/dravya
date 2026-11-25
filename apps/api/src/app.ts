import { randomUUID } from "node:crypto";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type ErrorRequestHandler, type Express } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { env } from "./env.ts";
import { logger } from "./logger.ts";

export type Readiness = {
  isReady: () => boolean;
};

const PROBE_PATHS = new Set(["/health", "/ready"]);

export function createApp(readiness: Readiness): Express {
  const app = express();

  // Exactly one reverse-proxy hop (Railway/Render) so rate limiters see the real client IP.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = randomUUID();
        res.setHeader("x-request-id", id);
        return id;
      },
      autoLogging: { ignore: (req) => PROBE_PATHS.has(req.url ?? "") },
    }),
  );
  app.use(helmet());
  app.use(cors({ origin: env.WEB_ORIGIN, credentials: true }));
  app.use(express.json({ limit: "512kb" }));
  app.use(cookieParser());

  // Unauthenticated liveness/readiness probes.
  app.get("/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.get("/ready", (_req, res) => {
    if (!readiness.isReady()) {
      res.status(503).json({ status: "unavailable" });
      return;
    }
    res.status(200).json({ status: "ready" });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: { code: "NOT_FOUND" } });
  });

  app.use(errorHandler);

  return app;
}

const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  const status = httpStatusOf(err);

  if (status >= 500) {
    req.log.error({ err }, "unhandled request error");
  } else {
    req.log.warn({ status }, "request rejected");
  }

  if (res.headersSent) {
    res.end();
    return;
  }

  res.status(status).json({ error: { code: errorCodeFor(status) } });
};

function httpStatusOf(err: unknown): number {
  if (typeof err === "object" && err !== null) {
    const candidate = (err as { status?: unknown; statusCode?: unknown }).status ??
      (err as { statusCode?: unknown }).statusCode;
    if (typeof candidate === "number" && candidate >= 400 && candidate < 600) {
      return candidate;
    }
  }
  return 500;
}

function errorCodeFor(status: number): string {
  switch (status) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 413:
      return "PAYLOAD_TOO_LARGE";
    case 429:
      return "RATE_LIMITED";
    default:
      return status >= 500 ? "INTERNAL_ERROR" : "REQUEST_ERROR";
  }
}
