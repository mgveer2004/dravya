import { config as loadDotenv } from "dotenv";
import { z } from "zod";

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
    DATABASE_URL: SupavisorTransactionUrl,
    JWT_SECRET: z.string().min(64, { message: "must be at least 64 characters" }),
    APP_LOGIN_URL: z.url().default("http://localhost:3000/login"),
    EMAIL_FROM: optional(z.string().min(3).max(320)),
    RESEND_API_KEY: optional(z.string().min(1)),
    SMTP_HOST: optional(z.string().min(1)),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: z.stringbool().default(false),
    SMTP_USER: optional(z.string().min(1)),
    SMTP_PASS: optional(z.string().min(1)),
  })
  .superRefine((env, ctx) => {
    if ((env.RESEND_API_KEY || env.SMTP_HOST) && !env.EMAIL_FROM) {
      ctx.addIssue({ code: "custom", path: ["EMAIL_FROM"], message: "required when RESEND_API_KEY or SMTP_HOST is set" });
    }
    if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASS)) {
      ctx.addIssue({ code: "custom", path: ["SMTP_PASS"], message: "SMTP_USER and SMTP_PASS must be set together" });
    }
  });

export type Env = z.output<typeof EnvSchema>;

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
