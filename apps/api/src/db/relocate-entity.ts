/**
 * Developer-only pin relocation for an ACTIVE doctor or chemist:
 *
 *   pnpm --filter api relocate-entity -- --type doctor --code DHC26HCPA000001 \
 *     --lat 12.9716 --lng 77.5946 --reason "Clinic moved to new premises"
 *
 * Approved coordinates are locked for every request-path role (guard_entity_update trigger), so a
 * wrong pin can only be corrected here, through the app_admin pool, by someone with database access.
 * Only latitude, longitude and pin_captured_at change (the identity, code and visit count never do),
 * and a RELOCATED entry with the before / after coordinates and the reason is appended to
 * entity_approval_logs, attributed to the single CEO account (or `--actor-email`).
 */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ENTITY_TYPES, latitudeSchema, longitudeSchema, type EntityType } from "@dravya/shared";
import { z } from "zod";
import type { Sessions } from "./session.ts";

export type RelocateInput = {
  type: EntityType;
  /** Permanent code (DHC26HCPA… / DHC26PHRA…). */
  code: string;
  latitude: number;
  longitude: number;
  reason: string;
  /** Defaults to the CEO. */
  actorEmail?: string;
};

export type RelocateResult = {
  type: EntityType;
  id: string;
  code: string;
  previous: { latitude: number; longitude: number };
  next: { latitude: number; longitude: number };
};

export class RelocationError extends Error {
  constructor(readonly code: "ENTITY_NOT_FOUND" | "ENTITY_NOT_ACTIVE" | "ACTOR_NOT_FOUND" | "UPDATE_REJECTED") {
    super(code);
    this.name = "RelocationError";
  }
}

const TABLES: Record<EntityType, string> = { doctor: "public.doctors", chemist: "public.chemists" };

export async function relocateEntity(sessions: Sessions, input: RelocateInput): Promise<RelocateResult> {
  const table = TABLES[input.type];

  return sessions.withAdminSession(async (client) => {
    const found = await client.query<{ id: string; status: string; latitude: number; longitude: number }>(
      `SELECT id, status::text AS status, latitude, longitude FROM ${table} WHERE code = $1`,
      [input.code],
    );
    const entity = found.rows[0];
    if (!entity) throw new RelocationError("ENTITY_NOT_FOUND");
    if (entity.status !== "ACTIVE") throw new RelocationError("ENTITY_NOT_ACTIVE");

    const actor = await client.query<{ id: string }>(
      input.actorEmail
        ? "SELECT id FROM public.users WHERE lower(email) = lower($1) AND status = 'ACTIVE'"
        : "SELECT id FROM public.users WHERE role = 'CEO' AND status = 'ACTIVE' AND $1::text IS NULL",
      [input.actorEmail ?? null],
    );
    const actorId = actor.rows[0]?.id;
    if (!actorId) throw new RelocationError("ACTOR_NOT_FOUND");

    const updated = await client.query(
      `UPDATE ${table}
       SET latitude = $2, longitude = $3, pin_captured_at = now(), updated_at = now()
       WHERE id = $1 AND status::text = 'ACTIVE'`,
      [entity.id, input.latitude, input.longitude],
    );
    if (updated.rowCount !== 1) throw new RelocationError("UPDATE_REJECTED");

    const previous = { latitude: entity.latitude, longitude: entity.longitude };
    const next = { latitude: input.latitude, longitude: input.longitude };
    const isDoctor = input.type === "doctor";
    await client.query(
      `INSERT INTO public.entity_approval_logs
         (target_type, doctor_id, chemist_id, action, actor_user_id, previous_values, new_values, reason)
       VALUES ($1, $2, $3, 'RELOCATED', $4, $5::jsonb, $6::jsonb, $7)`,
      [
        isDoctor ? "DOCTOR" : "CHEMIST",
        isDoctor ? entity.id : null,
        isDoctor ? null : entity.id,
        actorId,
        JSON.stringify(previous),
        JSON.stringify({ ...next, via: "relocate-entity CLI" }),
        input.reason,
      ],
    );
    return { type: input.type, id: entity.id, code: input.code, previous, next };
  });
}

const CliSchema = z.strictObject({
  type: z.enum(ENTITY_TYPES),
  code: z.string().trim().regex(/^[A-Z0-9]{8,32}$/, "expected the permanent entity code"),
  lat: z.coerce.number().pipe(latitudeSchema),
  lng: z.coerce.number().pipe(longitudeSchema),
  reason: z.string().trim().min(5).max(500),
  "actor-email": z.email().optional(),
});

export function parseRelocateArgs(argv: readonly string[]): RelocateInput {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    options: {
      type: { type: "string" },
      code: { type: "string" },
      lat: { type: "string" },
      lng: { type: "string" },
      reason: { type: "string" },
      "actor-email": { type: "string" },
    },
  });
  const parsed = CliSchema.parse(values);
  return {
    type: parsed.type,
    code: parsed.code,
    latitude: parsed.lat,
    longitude: parsed.lng,
    reason: parsed.reason,
    ...(parsed["actor-email"] ? { actorEmail: parsed["actor-email"] } : {}),
  };
}

async function main(): Promise<void> {
  // Loaded lazily so importing this module (tests, tooling) never touches the environment.
  await import("../config/env.ts");
  const { logger } = await import("../logger.ts");
  const { asDb, createRuntimePools } = await import("./pool.ts");
  const { createSessions } = await import("./session.ts");

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    logger.fatal("relocate-entity needs DATABASE_URL in apps/api/.env");
    process.exitCode = 1;
    return;
  }

  let input: RelocateInput;
  try {
    input = parseRelocateArgs(process.argv.slice(2).filter((arg) => arg !== "--"));
  } catch (err) {
    logger.fatal(
      { problem: err instanceof Error ? err.message : "invalid arguments" },
      "usage: relocate-entity --type doctor|chemist --code <CODE> --lat <n> --lng <n> --reason <text> [--actor-email <email>]",
    );
    process.exitCode = 1;
    return;
  }

  const pools = createRuntimePools(databaseUrl);
  const sessions = createSessions({ request: asDb(pools.request, "request"), admin: asDb(pools.admin, "admin") });
  try {
    const result = await relocateEntity(sessions, input);
    logger.info(result, "pin relocated and audit entry written");
  } catch (err) {
    logger.fatal({ err }, "relocate-entity failed; nothing was changed");
    process.exitCode = 1;
  } finally {
    await pools.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
