import { randomUUID } from "node:crypto";
import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type ErrorRequestHandler, type Express } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import type { JwtService } from "./auth/jwt.ts";
import { DEFAULT_JOINT_VISIT_CONFIG, type JointVisitConfig } from "./config/joint-visit.ts";
import type { Sessions } from "./db/session.ts";
import type { ExportGate } from "./exports/csv-stream.ts";
import { HttpError } from "./http/errors.ts";
import { assertAllRoutesRegistered, registerRoutes } from "./http/routes.ts";
import { logger } from "./logger.ts";
import { DEFAULT_RATE_LIMITS, type RateLimitConfig } from "./middleware/rate-limit.ts";
import { createLiveHub, type LiveHub } from "./realtime/live-hub.ts";
import { adminRoutes } from "./routes/admin.ts";
import { alertRoutes } from "./routes/alerts.ts";
import { approvalRoutes } from "./routes/approvals.ts";
import { areaRoutes } from "./routes/areas.ts";
import { authRoutes } from "./routes/auth.ts";
import { chemistRoutes } from "./routes/chemists.ts";
import { doctorRoutes } from "./routes/doctors.ts";
import { exportRoutes } from "./routes/exports.ts";
import { geographyRoutes } from "./routes/geography.ts";
import { healthRoutes, type Readiness } from "./routes/health.ts";
import { jointVisitRoutes } from "./routes/joint-visits.ts";
import { linkRequestRoutes } from "./routes/link-requests.ts";
import { liveMapRoutes } from "./routes/live-map.ts";
import { meRoutes } from "./routes/me.ts";
import { messageRoutes } from "./routes/messages.ts";
import { microAreaRoutes } from "./routes/micro-areas.ts";
import { morningBundleRoutes } from "./routes/morning-bundle.ts";
import { mrAssignmentRoutes } from "./routes/mr-assignments.ts";
import { mrInsightRoutes } from "./routes/mr-insights.ts";
import { mrProfileRoutes } from "./routes/mr-profile.ts";
import { myPlannerRoutes } from "./routes/my-planner.ts";
import { notificationRoutes } from "./routes/notifications.ts";
import { productRoutes } from "./routes/products.ts";
import { reportRoutes } from "./routes/reports.ts";
import { routePlanRoutes } from "./routes/routes.ts";
import { scoringRoutes } from "./routes/scoring.ts";
import { syncRoutes } from "./routes/sync.ts";
import { territorySplitRoutes } from "./routes/territory-splits.ts";
import { trackingSettingsRoutes } from "./routes/tracking-settings.ts";
import { userRoutes } from "./routes/users.ts";
import { visitRecapRoutes } from "./routes/visit-recaps.ts";
import { visitRoutes } from "./routes/visits.ts";
import { zoneRoutes } from "./routes/zones.ts";
import type { EmailService } from "./services/email.ts";
import { createPushService, type PushService } from "./services/push.ts";

export type { Readiness } from "./routes/health.ts";

export type AppDeps = {
  sessions: Sessions;
  jwt: JwtService;
  email: EmailService;
  readiness: Readiness;
  /** `jointVisit` defaults to DEFAULT_JOINT_VISIT_CONFIG (250 m, 30 min). */
  config: { webOrigin: string; appLoginUrl: string; jointVisit?: JointVisitConfig };
  rateLimits?: Partial<RateLimitConfig>;
  /** Live position store + post-commit fan-out. Defaults to a private, un-hydrated hub (tests). */
  liveHub?: LiveHub;
  /** Server-wide single-export slot. Defaults to a private gate; injectable so tests can hold it. */
  exportGate?: ExportGate;
  /** Post-commit Expo push dispatcher. Defaults to the real Expo endpoint; injectable so tests can observe sends. */
  push?: PushService;
};

const PROBE_PATHS = new Set(["/health", "/ready"]);

/** CSV exports stream page by page with their own backpressure and stall deadline, which gzip buffering would defeat. */
const compressible: compression.CompressionFilter = (req, res) =>
  !String(res.getHeader("Content-Type") ?? "").startsWith("text/csv") && compression.filter(req, res);

export function createApp(deps: AppDeps): Express {
  const rateLimits: RateLimitConfig = { ...DEFAULT_RATE_LIMITS, ...deps.rateLimits };
  const hub = deps.liveHub ?? createLiveHub({ sessions: deps.sessions });
  const push = deps.push ?? createPushService({ sessions: deps.sessions, logger });
  const jointVisit = deps.config.jointVisit ?? DEFAULT_JOINT_VISIT_CONFIG;
  const app = express();

  // Exactly one reverse-proxy hop (Railway/Render) so rate limiters see the real client IP.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => {
        const id = randomUUID();
        res.setHeader("x-request-id", id);
        return id;
      },
      autoLogging: { ignore: (req) => PROBE_PATHS.has(req.url ?? "") },
    }),
  );
  app.use(helmet());
  app.use(cors({ origin: deps.config.webOrigin, credentials: true }));
  app.use(compression({ threshold: 1024, filter: compressible }));
  app.use(express.json({ limit: "512kb" }));
  app.use(cookieParser());

  registerRoutes(
    app,
    [
      ...healthRoutes({ sessions: deps.sessions, readiness: deps.readiness }),
      ...authRoutes({ sessions: deps.sessions, jwt: deps.jwt, webOrigin: deps.config.webOrigin, rateLimits }),
      ...userRoutes({ sessions: deps.sessions, email: deps.email, appLoginUrl: deps.config.appLoginUrl }),
      ...adminRoutes({ sessions: deps.sessions }),
      ...geographyRoutes({ sessions: deps.sessions }),
      ...areaRoutes({ sessions: deps.sessions }),
      ...zoneRoutes({ sessions: deps.sessions }),
      ...microAreaRoutes({ sessions: deps.sessions }),
      ...mrAssignmentRoutes({ sessions: deps.sessions }),
      ...territorySplitRoutes({ sessions: deps.sessions }),
      ...doctorRoutes({ sessions: deps.sessions }),
      ...chemistRoutes({ sessions: deps.sessions }),
      ...approvalRoutes({ sessions: deps.sessions, push }),
      ...linkRequestRoutes({ sessions: deps.sessions }),
      ...notificationRoutes({ sessions: deps.sessions }),
      ...messageRoutes({ sessions: deps.sessions }),
      ...reportRoutes({ sessions: deps.sessions }),
      ...mrProfileRoutes({ sessions: deps.sessions }),
      ...exportRoutes({ sessions: deps.sessions, limit: rateLimits.exportPerUser, ...(deps.exportGate ? { gate: deps.exportGate } : {}) }),
      ...meRoutes({ sessions: deps.sessions }),
      ...mrInsightRoutes({ sessions: deps.sessions }),
      ...routePlanRoutes({ sessions: deps.sessions, publisher: hub }),
      ...myPlannerRoutes({ sessions: deps.sessions }),
      ...syncRoutes({ sessions: deps.sessions, publisher: hub, batchLimit: rateLimits.syncBatchPerUser, jointVisit }),
      ...visitRoutes({ sessions: deps.sessions }),
      ...visitRecapRoutes({ sessions: deps.sessions }),
      ...jointVisitRoutes({ sessions: deps.sessions }),
      ...productRoutes({ sessions: deps.sessions }),
      ...morningBundleRoutes({ sessions: deps.sessions }),
      ...liveMapRoutes({ sessions: deps.sessions, hub }),
      ...alertRoutes({ sessions: deps.sessions }),
      ...trackingSettingsRoutes({ sessions: deps.sessions }),
      ...scoringRoutes({ sessions: deps.sessions, jointVisit }),
    ],
    { jwt: deps.jwt, sessions: deps.sessions, authenticatedPerUser: rateLimits.authenticatedPerUser },
  );
  assertAllRoutesRegistered(app);

  app.use((_req, res) => {
    res.status(404).json({ error: { code: "NOT_FOUND" } });
  });

  app.use(errorHandler);

  return app;
}

/** Clients only ever see a status and a code (plus field paths for validation errors). */
const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  const status = err instanceof HttpError ? err.status : httpStatusOf(err);

  if (status >= 500) {
    req.log.error({ err }, "unhandled request error");
  } else {
    req.log.warn({ status, code: err instanceof HttpError ? err.code : undefined }, "request rejected");
  }

  if (res.headersSent) {
    res.end();
    return;
  }

  if (err instanceof HttpError) {
    res.status(status).json({ error: { code: err.code, ...(err.details === undefined ? {} : { details: err.details }) } });
    return;
  }
  res.status(status).json({ error: { code: errorCodeFor(status) } });
};

/** Honors status only from body-parser style errors (4xx); anything else is an opaque 500. */
function httpStatusOf(err: unknown): number {
  if (typeof err === "object" && err !== null) {
    const candidate = (err as { status?: unknown; statusCode?: unknown }).status ??
      (err as { statusCode?: unknown }).statusCode;
    if (typeof candidate === "number" && candidate >= 400 && candidate < 500) {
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
