import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { DEFAULT_JOINT_VISIT_CONFIG, JOINT_VISIT_RADIUS_BOUNDS, JOINT_VISIT_WINDOW_BOUNDS, type JointVisitConfig } from "./joint-visit.ts";

loadDotenv({ quiet: true });

const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;

/** Parsed on its own so the logger never depends on the rest of the environment being valid. */
export const logLevel = z.enum(LOG_LEVELS).catch("info").parse(process.env.LOG_LEVEL);

/** dotenv yields "" for `KEY=`; treat blank values as unset. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

const SupavisorTransactionUrl = z.string().refine(
  (value) => {
    try {
      const url = new URL(value);
      return (url.protocol === "postgresql:" || url.protocol === "postgres:") && url.port === "6543";
    } catch {
      return false;
    }
  },
  { message: "must be a postgresql:// URL on the Supavisor transaction pooler (port 6543)" },
);

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    WEB_ORIGIN: z.url().default("http://localhost:3000"),
    LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
    /** Legacy single login (`postgres`): non-production only. Production uses the two least-privilege URLs below. */
    DATABASE_URL: optional(SupavisorTransactionUrl),
    /** Pool logs in as `dravya_api_request` (migration 0012); can only SET ROLE app_request. */
    DATABASE_URL_REQUEST: optional(SupavisorTransactionUrl),
    /** Pool logs in as `dravya_api_admin` (migration 0012); can only SET ROLE app_admin. */
    DATABASE_URL_ADMIN: optional(SupavisorTransactionUrl),
    JWT_SECRET: z.string().min(64, { message: "must be at least 64 characters" }),
    APP_LOGIN_URL: z.url().default("http://localhost:3000/login"),
    EMAIL_FROM: optional(z.string().min(3).max(320)),
    RESEND_API_KEY: optional(z.string().min(1)),
    SMTP_HOST: optional(z.string().min(1)),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: z.stringbool().default(false),
    SMTP_USER: optional(z.string().min(1)),
    SMTP_PASS: optional(z.string().min(1)),
    JOINT_VISIT_RADIUS_METERS: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().int().min(JOINT_VISIT_RADIUS_BOUNDS.min).max(JOINT_VISIT_RADIUS_BOUNDS.max).default(DEFAULT_JOINT_VISIT_CONFIG.radiusMeters),
    ),
    JOINT_VISIT_WINDOW_MINUTES: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().int().min(JOINT_VISIT_WINDOW_BOUNDS.min).max(JOINT_VISIT_WINDOW_BOUNDS.max).default(DEFAULT_JOINT_VISIT_CONFIG.windowMinutes),
    ),
  })
  .superRefine((env, ctx) => {
    const split = Boolean(env.DATABASE_URL_REQUEST) || Boolean(env.DATABASE_URL_ADMIN);
    if (split && !(env.DATABASE_URL_REQUEST && env.DATABASE_URL_ADMIN)) {
      ctx.addIssue({
        code: "custom",
        path: [env.DATABASE_URL_REQUEST ? "DATABASE_URL_ADMIN" : "DATABASE_URL_REQUEST"],
        message: "DATABASE_URL_REQUEST and DATABASE_URL_ADMIN must be set together",
      });
    } else if (!split && !env.DATABASE_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["DATABASE_URL_REQUEST"],
        message: "set DATABASE_URL_REQUEST and DATABASE_URL_ADMIN (or DATABASE_URL outside production)",
      });
    } else if (!split && env.NODE_ENV === "production") {
      ctx.addIssue({
        code: "custom",
        path: ["DATABASE_URL_REQUEST"],
        message: "required in production: the API must not log in as postgres (use the dravya_api_* login roles)",
      });
    }
    if ((env.RESEND_API_KEY || env.SMTP_HOST) && !env.EMAIL_FROM) {
      ctx.addIssue({ code: "custom", path: ["EMAIL_FROM"], message: "required when RESEND_API_KEY or SMTP_HOST is set" });
    }
    if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASS)) {
      ctx.addIssue({ code: "custom", path: ["SMTP_PASS"], message: "SMTP_USER and SMTP_PASS must be set together" });
    }
  });

export type Env = z.output<typeof EnvSchema>;

export type DatabaseUrls = {
  request: string;
  admin: string;
  /** True when both pools use the zero-privilege login roles, so boot must verify that role posture. */
  leastPrivilege: boolean;
};

/** Split URLs win; otherwise the single legacy URL serves both pools (parseEnv guarantees one of the two). */
export function databaseUrls(env: Env): DatabaseUrls {
  if (env.DATABASE_URL_REQUEST && env.DATABASE_URL_ADMIN) {
    return { request: env.DATABASE_URL_REQUEST, admin: env.DATABASE_URL_ADMIN, leastPrivilege: true };
  }
  if (!env.DATABASE_URL) throw new Error("No database URL configured");
  return { request: env.DATABASE_URL, admin: env.DATABASE_URL, leastPrivilege: false };
}

export const jointVisitConfig = (env: Env): JointVisitConfig => ({
  radiusMeters: env.JOINT_VISIT_RADIUS_METERS,
  windowMinutes: env.JOINT_VISIT_WINDOW_MINUTES,
});

/** Reports only variable names and rule violations, never values. */
export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new Error(`Invalid environment configuration:\n${problems.join("\n")}`);
  }
  return result.data;
}

/** Fail-closed loader for the server entry point. */
export function loadEnv(): Env {
  try {
    return parseEnv(process.env);
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
  }
}
