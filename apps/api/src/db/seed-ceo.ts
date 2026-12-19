/**
 * One-time CEO bootstrap: `pnpm --filter api seed:ceo`.
 *
 * Reads CEO_NAME / CEO_EMAIL / CEO_PHONE / CEO_PASSWORD from apps/api/.env and inserts the single
 * CEO through an app_admin transaction on the runtime pooler. Idempotent: if a CEO already exists
 * it exits 0 without touching anything (users_single_ceo_key also blocks a racing second insert).
 */
import "../config/env.ts";
import { CreateUserRequestSchema, NewPasswordSchema } from "@dravya/shared";
import { z } from "zod";
import { hashPassword } from "../auth/password.ts";
import { logger } from "../logger.ts";
import { asDb, createRuntimePools } from "./pool.ts";
import { createSessions } from "./session.ts";

const CEO_PASSWORD_MIN_LENGTH = 12;

const SeedEnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  CEO_NAME: CreateUserRequestSchema.shape.full_name,
  CEO_EMAIL: CreateUserRequestSchema.shape.email,
  CEO_PHONE: CreateUserRequestSchema.shape.phone,
  CEO_PASSWORD: NewPasswordSchema.min(CEO_PASSWORD_MIN_LENGTH),
});

const parsed = SeedEnvSchema.safeParse(process.env);
if (!parsed.success) {
  const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  logger.fatal({ problems }, "seed:ceo configuration invalid (values are never printed)");
  process.exit(1);
}
const seed = parsed.data;

const pools = createRuntimePools(seed.DATABASE_URL);
const sessions = createSessions({ request: asDb(pools.request, "request"), admin: asDb(pools.admin, "admin") });

try {
  const passwordHash = await hashPassword(seed.CEO_PASSWORD);
  const outcome = await sessions.withAdminSession(async (client) => {
    const existing = await client.query<{ id: string }>("SELECT id FROM public.users WHERE role = 'CEO'");
    if (existing.rows[0]) return { created: false, id: existing.rows[0].id };

    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO public.users (full_name, email, phone, role, manager_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, 'CEO', NULL, $4, false)
       ON CONFLICT (role) WHERE role = 'CEO' DO NOTHING
       RETURNING id`,
      [seed.CEO_NAME, seed.CEO_EMAIL, seed.CEO_PHONE, passwordHash],
    );
    return { created: rows.length === 1, id: rows[0]?.id ?? null };
  });

  logger.info(outcome, outcome.created ? "CEO created" : "CEO already exists; nothing to do");
} catch (err) {
  logger.fatal({ err }, "seed:ceo failed");
  process.exitCode = 1;
} finally {
  await pools.end();
}
