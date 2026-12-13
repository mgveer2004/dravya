/**
 * Dev-only Live Route Tracker fixture: `pnpm --filter @dravya/api seed:today -- --lat=12.9285 --lng=77.5835`.
 *
 * Rebuilds today's (IST) route for the dev MR of Area DEV-TST-01 around one point, usually the tester's desk:
 *
 *   Stop 1   0 m          Dr. Ananya Sharma (FRONT_DOOR)                      -> arrival + 60 s doorstep dwell
 *   Stop 2   35 m north   Dr. Vikram Rao (FRONT_DOOR)                         -> dual-pin arrival,
 *            35 m south   + Lakshmi Medicals (his PRIMARY linked chemist)        independent doorstep locks
 *   Stop 3   450 m east   City Care Hospital MAIN_GATE: Dr. Meera Iyer (gate)  -> upcoming gray pins,
 *                         + Dr. Arjun Menon (joins the gate pin)                 Red Alert beyond 250 m
 *
 * The plan is PUBLISHED, WORKDAY and a Joint Visit Day with the MR's ASM. `--lat` / `--lng` default to the Dev
 * Jayanagar territory.
 *
 * Re-runnable at any time: entities are found by name in the MR's Micro-Area and their pins moved to the new
 * layout; an existing plan for today keeps its id but loses every stop (visits, alerts and joint-visit cards
 * cascade away) and its Start Route / Start Navigation / End Route stamps, so the day can be replayed from scratch.
 *
 * Prerequisite: `pnpm --filter @dravya/api db:seed-dev` (dev staff, territory and the MR's Area assignment).
 * Passwords are never touched, so a phone that is already signed in stays signed in. Refuses NODE_ENV=production.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { latitudeSchema, longitudeSchema } from "@dravya/shared";
import pg from "pg";
import { z } from "zod";
import "../config/env.ts";
import { logger } from "../logger.ts";
import { pgConnectionParams } from "./connection.ts";
import type { DbClient } from "./types.ts";

/* -------------------------------------------------------------------------- */
/* Fixture definition                                                          */
/* -------------------------------------------------------------------------- */

/** Created by db:seed-dev. */
const DEV_MR_EMAIL = "dev.mr@dravya.test";
const DEV_AREA_CODE = "DEV-TST-01";
const DEV_MICRO_AREA = "Dev 4th Block";

export interface Point {
  latitude: number;
  longitude: number;
}

/** Dev Jayanagar, between the db:seed-dev doctors. */
export const DEFAULT_ORIGIN: Readonly<Point> = Object.freeze({ latitude: 12.9285, longitude: 77.5835 });

/** Same mean Earth radius as app_private.haversine_m, so the server measures the distances printed here. */
const EARTH_RADIUS_M = 6_371_008.8;

/** The point `meters` away from `origin` along `bearingDeg` (0 = north, 90 = east), rounded to ~1 cm. */
export function offsetPoint(origin: Point, meters: number, bearingDeg: number): Point {
  const angular = meters / EARTH_RADIUS_M;
  const bearing = (bearingDeg * Math.PI) / 180;
  const lat1 = (origin.latitude * Math.PI) / 180;
  const lng1 = (origin.longitude * Math.PI) / 180;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing));
  const lng2 =
    lng1 +
    Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2));
  const round = (radians: number) => Math.round(((radians * 180) / Math.PI) * 1e7) / 1e7;
  return { latitude: round(lat2), longitude: round(lng2) };
}

interface DoctorSpec {
  fullName: string;
  specialty: string;
  qualification: string;
  category: "A" | "B" | "C";
  facilityType: "FRONT_DOOR" | "MAIN_GATE";
  clinicName: string;
  address: string;
  phone: string;
}

const DOCTORS = {
  ananya: {
    fullName: "Dr. Ananya Sharma",
    specialty: "General Physician",
    qualification: "MBBS, MD",
    category: "A",
    facilityType: "FRONT_DOOR",
    clinicName: "Sharma Family Clinic",
    address: "21, 4th Block, Jayanagar, Bengaluru",
    phone: "+919000000111",
  },
  vikram: {
    fullName: "Dr. Vikram Rao",
    specialty: "Diabetologist",
    qualification: "MBBS, MD Medicine",
    category: "B",
    facilityType: "FRONT_DOOR",
    clinicName: "Rao Diabetes Centre",
    address: "34, 4th Block, Jayanagar, Bengaluru",
    phone: "+919000000112",
  },
  meera: {
    fullName: "Dr. Meera Iyer",
    specialty: "Cardiologist",
    qualification: "MBBS, DM Cardiology",
    category: "A",
    facilityType: "MAIN_GATE",
    clinicName: "City Care Hospital",
    address: "City Care Hospital, 9th Main, 4th Block, Jayanagar, Bengaluru",
    phone: "+919000000113",
  },
  arjun: {
    fullName: "Dr. Arjun Menon",
    specialty: "Orthopaedic Surgeon",
    qualification: "MBBS, MS Ortho",
    category: "B",
    facilityType: "MAIN_GATE",
    clinicName: "City Care Hospital",
    address: "City Care Hospital, 9th Main, 4th Block, Jayanagar, Bengaluru",
    phone: "+919000000114",
  },
} as const satisfies Record<string, DoctorSpec>;

const CHEMIST = {
  name: "Lakshmi Medicals",
  ownerName: "S. Lakshmi",
  drugLicense: "KA-DEV-0101",
  address: "36, 4th Block, Jayanagar, Bengaluru",
  phone: "+919000000211",
} as const;

/** Stop distances (metres) and bearings from the origin. */
const LAYOUT = {
  stop2Doctor: { meters: 35, bearing: 0 },
  // Opposite side of the origin: ~70 m from Dr. Vikram Rao, so each pin's 50 m doorstep lock is reachable alone.
  stop2Chemist: { meters: 35, bearing: 180 },
  stop3Gate: { meters: 450, bearing: 90 },
} as const;

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

async function maybeOne<R extends object>(client: DbClient, text: string, params: readonly unknown[]) {
  const { rows } = await client.query<R>(text, params);
  return rows[0];
}

async function requireOne<R extends object>(client: DbClient, text: string, params: readonly unknown[]) {
  const row = await maybeOne<R>(client, text, params);
  if (!row) throw new Error(`Expected a row from: ${text.split("\n")[0]}`);
  return row;
}

function assertNotProduction(): void {
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production") {
    throw new Error("seed:today refuses to run when NODE_ENV=production.");
  }
}

interface Context {
  mrId: string;
  asmId: string;
  microAreaId: string;
}

/** Finds the doctor by name in the Micro-Area (creating it ACTIVE), then pins it, MAIN_GATE joiners onto `gateId`. */
async function upsertDoctor(client: DbClient, ctx: Context, spec: DoctorSpec, pin: Point, gateId: string | null): Promise<string> {
  const existing = await maybeOne<{ id: string }>(
    client,
    "SELECT id FROM public.doctors WHERE micro_area_id = $1 AND full_name = $2 AND status <> 'REJECTED'",
    [ctx.microAreaId, spec.fullName],
  );
  if (!existing) {
    // A joiner's pin columns are overwritten with the gate's by the doctors_stamp_geo trigger.
    const created = await requireOne<{ id: string }>(
      client,
      `INSERT INTO public.doctors
         (full_name, phone, specialty, qualification, category, facility_type, shared_pin_doctor_id, micro_area_id,
          address, clinic_name, latitude, longitude, pin_accuracy_meters, pin_captured_at,
          status, submitted_by_role, created_by, approved_by, approved_at)
       VALUES ($1, $2, $3, $4, $5::public.doctor_category, $6::public.facility_type, $7, $8,
               $9, $10, $11, $12, 8, now(),
               'ACTIVE', 'MR', $13, $14, now())
       RETURNING id`,
      [
        spec.fullName, spec.phone, spec.specialty, spec.qualification, spec.category, spec.facilityType, gateId,
        ctx.microAreaId, spec.address, spec.clinicName, pin.latitude, pin.longitude, ctx.mrId, ctx.asmId,
      ],
    );
    return created.id;
  }
  // Owner connection: guard_entity_update exempts it, as it does the relocate-entity CLI.
  await client.query(
    `UPDATE public.doctors
     SET facility_type = $2::public.facility_type, shared_pin_doctor_id = $3, is_dispensing = false,
         latitude = $4, longitude = $5, pin_captured_at = now(),
         status = 'ACTIVE', approved_by = coalesce(approved_by, $6), approved_at = coalesce(approved_at, now()),
         rejection_reason = NULL, updated_at = now()
     WHERE id = $1`,
    [existing.id, spec.facilityType, gateId, pin.latitude, pin.longitude, ctx.asmId],
  );
  return existing.id;
}

async function upsertChemist(client: DbClient, ctx: Context, pin: Point): Promise<string> {
  const existing = await maybeOne<{ id: string }>(
    client,
    "SELECT id FROM public.chemists WHERE micro_area_id = $1 AND name = $2 AND status <> 'REJECTED'",
    [ctx.microAreaId, CHEMIST.name],
  );
  if (!existing) {
    const created = await requireOne<{ id: string }>(
      client,
      `INSERT INTO public.chemists
         (name, owner_name, phone, micro_area_id, address, drug_license_number,
          latitude, longitude, pin_accuracy_meters, pin_captured_at,
          status, submitted_by_role, created_by, approved_by, approved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 8, now(), 'ACTIVE', 'MR', $9, $10, now())
       RETURNING id`,
      [
        CHEMIST.name, CHEMIST.ownerName, CHEMIST.phone, ctx.microAreaId, CHEMIST.address, CHEMIST.drugLicense,
        pin.latitude, pin.longitude, ctx.mrId, ctx.asmId,
      ],
    );
    return created.id;
  }
  await client.query(
    `UPDATE public.chemists
     SET latitude = $2, longitude = $3, pin_captured_at = now(),
         status = 'ACTIVE', approved_by = coalesce(approved_by, $4), approved_at = coalesce(approved_at, now()),
         rejection_reason = NULL, updated_at = now()
     WHERE id = $1`,
    [existing.id, pin.latitude, pin.longitude, ctx.asmId],
  );
  return existing.id;
}

/** Runs after the pins move: a large `--lat` / `--lng` jump can make the remeasure trigger reject the old link. */
async function ensurePrimaryLink(client: DbClient, ctx: Context, doctorId: string, chemistId: string): Promise<void> {
  await client.query(
    `INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, status, requested_by, approved_by, approved_at)
     SELECT $1, $2,
            CASE WHEN EXISTS (SELECT 1 FROM public.doctor_chemist_links AS p
                              WHERE p.doctor_id = $1 AND p.link_tier = 'PRIMARY' AND p.status = 'ACTIVE')
                 THEN 'SECONDARY' ELSE 'PRIMARY' END,
            'ACTIVE', $3, $4, now()
     WHERE NOT EXISTS (SELECT 1 FROM public.doctor_chemist_links AS l
                       WHERE l.doctor_id = $1 AND l.chemist_id = $2 AND l.status <> 'REJECTED')`,
    [doctorId, chemistId, ctx.mrId, ctx.asmId],
  );
}

/* -------------------------------------------------------------------------- */
/* Seed                                                                        */
/* -------------------------------------------------------------------------- */

export interface TodayRouteResult {
  planId: string;
  planDate: string;
  replacedStops: number;
  origin: Point;
  stops: { sequence: number; label: string; pin: Point; meters: number }[];
}

/** One transaction on an owner-level connection. Exported for the PGlite test harness. */
export async function seedTodayRoute(client: DbClient, origin: Point = DEFAULT_ORIGIN): Promise<TodayRouteResult> {
  assertNotProduction();

  await client.query("BEGIN");
  try {
    /* ---- Dev MR, their ASM and the Micro-Area (all from db:seed-dev) ------------------------------------ */
    const mr = await maybeOne<{ id: string; manager_id: string | null }>(
      client,
      "SELECT id, manager_id FROM public.users WHERE lower(email) = $1 AND role = 'MR' AND status = 'ACTIVE'",
      [DEV_MR_EMAIL],
    );
    if (!mr?.manager_id) throw new Error(`No ACTIVE dev MR (${DEV_MR_EMAIL}). Run \`pnpm --filter @dravya/api db:seed-dev\` first.`);
    const asm = await maybeOne<{ id: string }>(
      client,
      "SELECT id FROM public.users WHERE id = $1 AND role = 'ASM' AND status = 'ACTIVE'",
      [mr.manager_id],
    );
    if (!asm) throw new Error("The dev MR does not report to an ACTIVE ASM. Re-run db:seed-dev.");

    const microArea = await maybeOne<{ id: string }>(
      client,
      `SELECT m.id
       FROM public.micro_areas AS m
       JOIN public.areas AS a ON a.id = m.area_id
       JOIN public.area_assignments AS aa ON aa.area_id = a.id AND aa.unassigned_at IS NULL AND aa.mr_user_id = $1
       WHERE a.code = $2 AND m.name = $3`,
      [mr.id, DEV_AREA_CODE, DEV_MICRO_AREA],
    );
    if (!microArea) {
      throw new Error(`The dev MR is not assigned to Area ${DEV_AREA_CODE} / ${DEV_MICRO_AREA}. Re-run db:seed-dev.`);
    }
    const ctx: Context = { mrId: mr.id, asmId: asm.id, microAreaId: microArea.id };

    /* ---- Entities, pinned around the origin -------------------------------------------------------------- */
    const vikramPin = offsetPoint(origin, LAYOUT.stop2Doctor.meters, LAYOUT.stop2Doctor.bearing);
    const lakshmiPin = offsetPoint(origin, LAYOUT.stop2Chemist.meters, LAYOUT.stop2Chemist.bearing);
    const gatePin = offsetPoint(origin, LAYOUT.stop3Gate.meters, LAYOUT.stop3Gate.bearing);

    const ananyaId = await upsertDoctor(client, ctx, DOCTORS.ananya, origin, null);
    const vikramId = await upsertDoctor(client, ctx, DOCTORS.vikram, vikramPin, null);
    const lakshmiId = await upsertChemist(client, ctx, lakshmiPin);
    await ensurePrimaryLink(client, ctx, vikramId, lakshmiId);
    const meeraId = await upsertDoctor(client, ctx, DOCTORS.meera, gatePin, null);
    const arjunId = await upsertDoctor(client, ctx, DOCTORS.arjun, gatePin, meeraId);

    /* ---- Today's plan: reuse the row, drop every stop, clear the MR lifecycle ---------------------------- */
    const { id: today } = await requireOne<{ id: string }>(
      client,
      "SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS id",
      [],
    );

    let replacedStops = 0;
    let plan = await maybeOne<{ id: string }>(
      client,
      "SELECT id FROM public.route_plans WHERE mr_user_id = $1 AND plan_date = $2::date",
      [mr.id, today],
    );
    if (plan) {
      // Cascades to targets, visits, field alerts, joint-visit cards and pre-call briefs of the old stops.
      replacedStops = (await client.query("DELETE FROM public.route_plan_stops WHERE route_plan_id = $1", [plan.id])).rowCount ?? 0;
      await client.query(
        `UPDATE public.route_plans
         SET planned_by = $2, day_type = 'WORKDAY', status = 'PUBLISHED', published_at = now(),
             is_joint_visit_day = true, joint_visit_asm_user_id = $2,
             route_started_at = NULL, navigation_started_at = NULL, route_ended_at = NULL, updated_at = now()
         WHERE id = $1`,
        [plan.id, asm.id],
      );
    } else {
      // date_trunc('week', ...) is the ISO Monday, which route_plans_week_starts_monday requires.
      plan = await requireOne<{ id: string }>(
        client,
        `INSERT INTO public.route_plans
           (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at,
            is_joint_visit_day, joint_visit_asm_user_id)
         VALUES ($1, $2, $3::date, date_trunc('week', $3::date)::date, 'WORKDAY', 'PUBLISHED', now(), true, $2)
         RETURNING id`,
        [mr.id, asm.id, today],
      );
    }

    const stopPlan: { targets: { doctorId?: string; chemistId?: string; linked?: true }[] }[] = [
      { targets: [{ doctorId: ananyaId }] },
      { targets: [{ doctorId: vikramId }, { chemistId: lakshmiId, linked: true }] },
      { targets: [{ doctorId: meeraId }, { doctorId: arjunId }] },
    ];
    for (const [index, stop] of stopPlan.entries()) {
      const stopRow = await requireOne<{ id: string }>(
        client,
        `INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by)
         VALUES ($1, $2, 'ASM_PLANNED', $3) RETURNING id`,
        [plan.id, index + 1, asm.id],
      );
      for (const target of stop.targets) {
        await client.query(
          `INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, chemist_id, is_linked_chemist)
           VALUES ($1, $2::public.target_type, $3, $4, $5)`,
          [stopRow.id, target.doctorId ? "DOCTOR" : "CHEMIST", target.doctorId ?? null, target.chemistId ?? null, target.linked ?? false],
        );
      }
    }

    await client.query("COMMIT");

    return {
      planId: plan.id,
      planDate: today,
      replacedStops,
      origin,
      stops: [
        { sequence: 1, label: `${DOCTORS.ananya.fullName} (Front Door)`, pin: origin, meters: 0 },
        { sequence: 2, label: `${DOCTORS.vikram.fullName} (Front Door)`, pin: vikramPin, meters: LAYOUT.stop2Doctor.meters },
        { sequence: 2, label: `${CHEMIST.name} (linked PRIMARY chemist)`, pin: lakshmiPin, meters: LAYOUT.stop2Chemist.meters },
        {
          sequence: 3,
          label: `${DOCTORS.meera.clinicName} Main Gate: ${DOCTORS.meera.fullName} + ${DOCTORS.arjun.fullName}`,
          pin: gatePin,
          meters: LAYOUT.stop3Gate.meters,
        },
      ],
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/* Runner                                                                      */
/* -------------------------------------------------------------------------- */

const CliSchema = z.strictObject({
  lat: z.coerce.number().pipe(latitudeSchema).optional(),
  lng: z.coerce.number().pipe(longitudeSchema).optional(),
});

export function parseTodayRouteArgs(argv: readonly string[]): Point {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    options: { lat: { type: "string" }, lng: { type: "string" } },
  });
  const parsed = CliSchema.parse(values);
  if ((parsed.lat === undefined) !== (parsed.lng === undefined)) throw new Error("Pass both --lat and --lng, or neither.");
  return parsed.lat !== undefined && parsed.lng !== undefined
    ? { latitude: parsed.lat, longitude: parsed.lng }
    : { ...DEFAULT_ORIGIN };
}

function printSummary(result: TodayRouteResult): void {
  // process.stdout, like db:seed-dev: a terminal report for the developer, not an application log.
  const fmt = (p: Point) => `${p.latitude.toFixed(7)}, ${p.longitude.toFixed(7)}`;
  const lines = [
    "",
    `Today's route ${result.planId} for ${result.planDate} IST: PUBLISHED, WORKDAY, Joint Visit Day.`,
    result.replacedStops > 0 ? `Replaced ${result.replacedStops} existing stop(s) and cleared Start / End Route.` : "Created fresh.",
    `Origin: ${fmt(result.origin)}`,
    "",
  ];
  for (const stop of result.stops) {
    lines.push(`  Stop ${stop.sequence}  ${String(stop.meters).padStart(3)} m  ${fmt(stop.pin)}  ${stop.label}`);
  }
  lines.push("", "On the phone: pull to refresh Home (forces the morning prefetch), then open the Live Route.", "");
  process.stdout.write(lines.join("\n"));
}

async function main(): Promise<void> {
  assertNotProduction();
  const origin = parseTodayRouteArgs(process.argv.slice(2).filter((arg) => arg !== "--"));

  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL is not set.");

  const pgClient = new pg.Client({ ...pgConnectionParams(url, "5432"), connectionTimeoutMillis: 10_000 });
  await pgClient.connect();
  try {
    const client: DbClient = {
      query: async (text, params) => {
        const result = await pgClient.query(text, params as unknown[] | undefined);
        return { rows: result.rows as never[], rowCount: result.rowCount };
      },
      release: () => undefined,
    };
    printSummary(await seedTodayRoute(client, origin));
  } finally {
    await pgClient.end();
  }
}

// Only when executed directly (tsx src/db/seed-today-route.ts); importing this module for tests runs nothing.
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err: unknown) => {
    logger.error({ err }, "seed:today failed");
    process.exitCode = 1;
  });
}
