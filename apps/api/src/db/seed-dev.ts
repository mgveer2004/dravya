/**
 * Dev-only fixture: `pnpm --filter api db:seed-dev`.
 *
 * Gives a fresh development database one complete, working Today's Route for the mobile MR Home Screen:
 *
 *   Region (DEV) > Zone > Area DEV-TST-01 > 2 Micro-Areas
 *   test ASM (holds the Zone) <- test MR (reports to the ASM, actively assigned to the Area)
 *   2 approved Doctors, 2 approved Chemists (one linked to a Doctor), 2 Products
 *   1 PUBLISHED WORKDAY Route Plan for today's IST date: 3 stops / 4 targets
 *
 * Runs over the database owner / migration connection (MIGRATION_DATABASE_URL, session pooler 5432), the same
 * one `db:seed` uses, because fixtures need the approved-state rows the request path can only reach via an ASM.
 * Every business rule is still enforced by the schema's own triggers and constraints; nothing is disabled.
 *
 * Idempotent: every row is found by a stable natural key before it is created, so re-running adds nothing new.
 * The one deliberate exception is the ASM / MR password: it is rotated on every run so the credentials printed
 * to the terminal always work. Refuses to run when NODE_ENV === "production".
 *
 * Prerequisite: the CEO must already exist (`pnpm --filter api seed:ceo`). Senior Manager and RBM rows are
 * created only because the schema forces every ASM to sit under an RBM > Senior Manager > CEO chain; they get
 * unusable random passwords and are never printed.
 */
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import "../config/env.ts";
import { generateTemporaryPassword, hashPassword } from "../auth/password.ts";
import { logger } from "../logger.ts";
import { pgConnectionParams } from "./connection.ts";
import type { DbClient } from "./types.ts";

/* -------------------------------------------------------------------------- */
/* Fixture definition                                                          */
/* -------------------------------------------------------------------------- */

type StaffRole = "SENIOR_MANAGER" | "RBM" | "ASM" | "MR";

interface StaffSpec {
  role: StaffRole;
  fullName: string;
  email: string;
  phone: string;
}

const STAFF = {
  seniorManager: { role: "SENIOR_MANAGER", fullName: "Dev Senior Manager", email: "dev.sm@dravya.test", phone: "+919000000001" },
  rbm: { role: "RBM", fullName: "Dev RBM", email: "dev.rbm@dravya.test", phone: "+919000000002" },
  asm: { role: "ASM", fullName: "Dev ASM", email: "dev.asm@dravya.test", phone: "+919000000003" },
  mr: { role: "MR", fullName: "Dev MR", email: "dev.mr@dravya.test", phone: "+919000000004" },
} as const satisfies Record<string, StaffSpec>;

const TERRITORY = {
  stateCode: "KA",
  stateName: "Karnataka",
  regionCode: "DEV",
  regionName: "Dev Region",
  zoneName: "Dev Zone",
  areaCode: "DEV-TST-01",
  areaShortCode: "TST",
  areaName: "Dev Jayanagar",
  microAreas: ["Dev 4th Block", "Dev 5th Block"],
} as const;

interface DoctorSpec {
  fullName: string;
  specialty: string;
  qualification: string;
  category: "A" | "B" | "C";
  clinicName: string;
  address: string;
  phone: string;
  microArea: 0 | 1;
  latitude: number;
  longitude: number;
}

const DOCTORS: readonly DoctorSpec[] = [
  {
    fullName: "Dr. Anita Rao",
    specialty: "General Physician",
    qualification: "MBBS, MD",
    category: "B",
    clinicName: "Rao Family Clinic",
    address: "12, 4th Block, Jayanagar, Bengaluru",
    phone: "+919000000101",
    microArea: 0,
    latitude: 12.9299,
    longitude: 77.5826,
  },
  {
    fullName: "Dr. Vikram Shetty",
    specialty: "Cardiologist",
    qualification: "MBBS, DM Cardiology",
    category: "A",
    clinicName: "Shetty Heart Care",
    address: "48, 5th Block, Jayanagar, Bengaluru",
    phone: "+919000000102",
    microArea: 1,
    latitude: 12.9345,
    longitude: 77.5895,
  },
];

interface ChemistSpec {
  name: string;
  ownerName: string;
  drugLicense: string;
  address: string;
  phone: string;
  microArea: 0 | 1;
  /** Index into DOCTORS of the doctor this chemist is attached to; null = independent. */
  linkedDoctor: 0 | 1 | null;
  latitude: number;
  longitude: number;
}

const CHEMISTS: readonly ChemistSpec[] = [
  {
    name: "Sri Lakshmi Medicals",
    ownerName: "K. Lakshmi",
    drugLicense: "KA-DEV-0001",
    address: "12A, 4th Block, Jayanagar, Bengaluru",
    phone: "+919000000201",
    microArea: 0,
    linkedDoctor: 0,
    latitude: 12.9301,
    longitude: 77.5829,
  },
  {
    name: "Jayanagar Health Pharmacy",
    ownerName: "R. Nair",
    drugLicense: "KA-DEV-0002",
    address: "50, 5th Block, Jayanagar, Bengaluru",
    phone: "+919000000202",
    microArea: 1,
    linkedDoctor: null,
    latitude: 12.935,
    longitude: 77.59,
  },
];

const PRODUCTS: readonly { name: string; packaging: string }[] = [
  { name: "Dravya Amlo 5", packaging: "10 x 10 tablets" },
  { name: "Dravya Metfo 500", packaging: "15 tablets strip" },
];

/** Route stops in visit order; entries index DOCTORS / CHEMISTS. A linked chemist rides on its doctor's stop. */
const ROUTE_STOPS: readonly { doctor?: 0 | 1; chemist?: 0 | 1; linkedChemist?: 0 | 1 }[] = [
  { doctor: 0, linkedChemist: 0 },
  { doctor: 1 },
  { chemist: 1 },
];

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

async function maybeOne<R extends { id: string }>(client: DbClient, text: string, params: readonly unknown[]) {
  const { rows } = await client.query<R>(text, params);
  return rows[0];
}

async function requireOne<R extends { id: string }>(client: DbClient, text: string, params: readonly unknown[]) {
  const row = await maybeOne<R>(client, text, params);
  if (!row) throw new Error(`Expected a row from: ${text.split("\n")[0]}`);
  return row;
}

export interface LoginCredential {
  role: "ASM" | "MR";
  fullName: string;
  email: string;
  employeeCode: string;
  temporaryPassword: string;
}

export interface DevSeedResult {
  credentials: { asm: LoginCredential; mr: LoginCredential };
  planDate: string;
  planId: string;
  stops: number;
  targets: number;
}

/** Fixture data and printed credentials must never reach a production database. */
function assertNotProduction(): void {
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production") {
    throw new Error("db:seed-dev refuses to run when NODE_ENV=production.");
  }
}

interface UserRow {
  id: string;
  employee_code: string | null;
}

/**
 * Finds a staff row by email. `login` set: a new row gets that password and an existing row is rotated to it
 * (and unlocked, with no forced password change, so the mobile app goes straight to Home). `login` null:
 * scaffolding row, created with an unusable random password and otherwise left untouched.
 */
async function ensureUser(
  client: DbClient,
  spec: StaffSpec,
  managerId: string,
  login: { password: string } | null,
): Promise<UserRow & { employee_code: string }> {
  const existing = await maybeOne<UserRow>(
    client,
    "SELECT id, employee_code FROM public.users WHERE lower(email) = $1",
    [spec.email],
  );

  let row: UserRow;
  if (existing) {
    if (login) {
      const hash = await hashPassword(login.password);
      row = await requireOne<UserRow>(
        client,
        `UPDATE public.users
         SET password_hash = $2, must_change_password = false, status = 'ACTIVE', updated_at = now()
         WHERE id = $1
         RETURNING id, employee_code`,
        [existing.id, hash],
      );
    } else {
      row = existing;
    }
  } else {
    const hash = await hashPassword(login?.password ?? randomBytes(24).toString("base64url"));
    // employee_code is assigned by the users_assign_employee_code trigger, never by the caller.
    row = await requireOne<UserRow>(
      client,
      `INSERT INTO public.users (full_name, email, phone, role, manager_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4::public.user_role, $5, $6, false)
       RETURNING id, employee_code`,
      [spec.fullName, spec.email, spec.phone, spec.role, managerId, hash],
    );
  }
  if (!row.employee_code) throw new Error(`${spec.role} ${spec.email} has no employee code`);
  return { id: row.id, employee_code: row.employee_code };
}

/* -------------------------------------------------------------------------- */
/* Seed                                                                        */
/* -------------------------------------------------------------------------- */

/** Runs the whole fixture in one transaction on an owner-level connection. Exported for the PGlite test harness. */
export async function seedDev(client: DbClient): Promise<DevSeedResult> {
  assertNotProduction();
  const asmPassword = generateTemporaryPassword();
  const mrPassword = generateTemporaryPassword();

  await client.query("BEGIN");
  try {
    /* ---- Staff chain (CEO > SM > RBM > ASM > MR) ---------------------------------------------------------- */
    const ceo = await maybeOne<{ id: string }>(client, "SELECT id FROM public.users WHERE role = 'CEO'", []);
    if (!ceo) throw new Error("No CEO exists yet. Run `pnpm --filter api seed:ceo` first, then re-run db:seed-dev.");

    const sm = await ensureUser(client, STAFF.seniorManager, ceo.id, null);
    const rbm = await ensureUser(client, STAFF.rbm, sm.id, null);
    const asm = await ensureUser(client, STAFF.asm, rbm.id, { password: asmPassword });
    const mr = await ensureUser(client, STAFF.mr, asm.id, { password: mrPassword });

    /* ---- Territory: State > Region > Zone > Area > 2 Micro-Areas ------------------------------------------ */
    await client.query("INSERT INTO public.states (code, name) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
      TERRITORY.stateCode,
      TERRITORY.stateName,
    ]);
    const state = await requireOne(client, "SELECT id FROM public.states WHERE code = $1", [TERRITORY.stateCode]);

    // A dedicated DEV region keeps the fixture away from the real Bengaluru / Mysore territory rows.
    await client.query("INSERT INTO public.cities (state_id, code, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [
      state.id,
      TERRITORY.regionCode,
      TERRITORY.regionName,
    ]);
    const region = await requireOne(client, "SELECT id FROM public.cities WHERE code = $1", [TERRITORY.regionCode]);

    await client.query(
      `INSERT INTO public.region_rbm_assignments (city_id, rbm_id, assigned_by)
       VALUES ($1, $2, $3) ON CONFLICT (city_id) DO NOTHING`,
      [region.id, rbm.id, sm.id],
    );

    let zone = await maybeOne<{ id: string; asm_id: string | null }>(
      client,
      "SELECT id, asm_id FROM public.zones WHERE city_id = $1 AND name = $2",
      [region.id, TERRITORY.zoneName],
    );
    if (!zone) {
      zone = await requireOne<{ id: string; asm_id: string | null }>(
        client,
        "INSERT INTO public.zones (city_id, name, asm_id) VALUES ($1, $2, $3) RETURNING id, asm_id",
        [region.id, TERRITORY.zoneName, asm.id],
      );
    } else if (zone.asm_id !== asm.id) {
      await client.query("UPDATE public.zones SET asm_id = $2, updated_at = now() WHERE id = $1", [zone.id, asm.id]);
    }

    let area = await maybeOne<{ id: string; zone_id: string | null }>(
      client,
      "SELECT id, zone_id FROM public.areas WHERE code = $1",
      [TERRITORY.areaCode],
    );
    if (!area) {
      area = await requireOne<{ id: string; zone_id: string | null }>(
        client,
        `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, created_by)
         VALUES ($1, $2, $3, $4, $5, 1, $6)
         RETURNING id, zone_id`,
        [region.id, zone.id, TERRITORY.areaName, TERRITORY.areaCode, TERRITORY.areaShortCode, rbm.id],
      );
    } else if (area.zone_id !== zone.id) {
      await client.query("UPDATE public.areas SET zone_id = $2, updated_at = now() WHERE id = $1", [area.id, zone.id]);
    }

    const microAreaIds: string[] = [];
    for (const name of TERRITORY.microAreas) {
      await client.query(
        `INSERT INTO public.micro_areas (area_id, name, created_by)
         VALUES ($1, $2, $3) ON CONFLICT (area_id, name) DO NOTHING`,
        [area.id, name, rbm.id],
      );
      microAreaIds.push((await requireOne(client, "SELECT id FROM public.micro_areas WHERE area_id = $1 AND name = $2", [area.id, name])).id);
    }
    const microAreaId = (index: 0 | 1): string => microAreaIds[index]!;

    // One active MR per Area: end any other MR's assignment, then (re)assign the dev MR.
    await client.query(
      `UPDATE public.area_assignments
       SET unassigned_at = now(), unassigned_by = $3
       WHERE area_id = $1 AND unassigned_at IS NULL AND mr_user_id <> $2`,
      [area.id, mr.id, asm.id],
    );
    const assignment = await maybeOne(
      client,
      "SELECT id FROM public.area_assignments WHERE area_id = $1 AND mr_user_id = $2 AND unassigned_at IS NULL",
      [area.id, mr.id],
    );
    if (!assignment) {
      await client.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [
        area.id,
        mr.id,
        asm.id,
      ]);
    }

    /* ---- Doctors (submitted by the MR, approved by the ASM; DHC..HCP code is stamped by trigger) ---------- */
    const doctorIds: string[] = [];
    for (const doctor of DOCTORS) {
      const microArea = microAreaId(doctor.microArea);
      let row = await maybeOne<{ id: string; status: string }>(
        client,
        "SELECT id, status::text AS status FROM public.doctors WHERE micro_area_id = $1 AND full_name = $2 AND status <> 'REJECTED'",
        [microArea, doctor.fullName],
      );
      if (!row) {
        row = await requireOne<{ id: string; status: string }>(
          client,
          `INSERT INTO public.doctors
             (full_name, phone, specialty, qualification, category, facility_type, micro_area_id, address, clinic_name,
              latitude, longitude, pin_accuracy_meters, pin_captured_at,
              status, submitted_by_role, created_by, approved_by, approved_at)
           VALUES ($1, $2, $3, $4, $5::public.doctor_category, 'FRONT_DOOR', $6, $7, $8,
                   $9, $10, 8, now(),
                   'ACTIVE', 'MR', $11, $12, now())
           RETURNING id, status::text AS status`,
          [
            doctor.fullName, doctor.phone, doctor.specialty, doctor.qualification, doctor.category, microArea,
            doctor.address, doctor.clinicName, doctor.latitude, doctor.longitude, mr.id, asm.id,
          ],
        );
      } else if (row.status !== "ACTIVE") {
        await client.query(
          "UPDATE public.doctors SET status = 'ACTIVE', approved_by = $2, approved_at = coalesce(approved_at, now()), rejection_reason = NULL WHERE id = $1",
          [row.id, asm.id],
        );
      }
      doctorIds.push(row.id);
    }
    const doctorId = (index: 0 | 1): string => doctorIds[index]!;

    /* ---- Chemists ---------------------------------------------------------------------------------------- */
    const chemistIds: string[] = [];
    for (const chemist of CHEMISTS) {
      const microArea = microAreaId(chemist.microArea);
      const linkedDoctorId = chemist.linkedDoctor === null ? null : doctorId(chemist.linkedDoctor);
      let row = await maybeOne<{ id: string; status: string }>(
        client,
        "SELECT id, status::text AS status FROM public.chemists WHERE micro_area_id = $1 AND name = $2 AND status <> 'REJECTED'",
        [microArea, chemist.name],
      );
      if (!row) {
        row = await requireOne<{ id: string; status: string }>(
          client,
          `INSERT INTO public.chemists
             (name, owner_name, phone, micro_area_id, address, drug_license_number,
              latitude, longitude, pin_accuracy_meters, pin_captured_at,
              status, submitted_by_role, created_by, approved_by, approved_at)
           VALUES ($1, $2, $3, $4, $5, $6,
                   $7, $8, 8, now(),
                   'ACTIVE', 'MR', $9, $10, now())
           RETURNING id, status::text AS status`,
          [
            chemist.name, chemist.ownerName, chemist.phone, microArea, chemist.address,
            chemist.drugLicense, chemist.latitude, chemist.longitude, mr.id, asm.id,
          ],
        );
      } else if (row.status !== "ACTIVE") {
        await client.query(
          "UPDATE public.chemists SET status = 'ACTIVE', approved_by = $2, approved_at = coalesce(approved_at, now()), rejection_reason = NULL WHERE id = $1",
          [row.id, asm.id],
        );
      }
      // Links live in doctor_chemist_links (chemists.linked_doctor_id mirrors them by trigger).
      if (linkedDoctorId) {
        await client.query(
          `INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, status, requested_by, approved_by, approved_at)
           SELECT $1, $2,
                  CASE WHEN EXISTS (SELECT 1 FROM public.doctor_chemist_links AS p
                                    WHERE p.doctor_id = $1 AND p.link_tier = 'PRIMARY' AND p.status = 'ACTIVE')
                       THEN 'SECONDARY' ELSE 'PRIMARY' END,
                  'ACTIVE', $3, $4, now()
           WHERE NOT EXISTS (SELECT 1 FROM public.doctor_chemist_links AS l
                             WHERE l.doctor_id = $1 AND l.chemist_id = $2 AND l.status <> 'REJECTED')`,
          [linkedDoctorId, row.id, mr.id, asm.id],
        );
      }
      chemistIds.push(row.id);
    }
    const chemistId = (index: 0 | 1): string => chemistIds[index]!;

    /* ---- Products (Shelf Stock Check catalog) -------------------------------------------------------------- */
    for (const product of PRODUCTS) {
      await client.query(
        "INSERT INTO public.products (name, packaging) VALUES ($1, $2) ON CONFLICT (name, packaging) DO NOTHING",
        [product.name, product.packaging],
      );
    }

    /* ---- Today's PUBLISHED route plan (IST) ---------------------------------------------------------------- */
    const today = (
      await requireOne<{ id: string }>(
        client,
        "SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS id",
        [],
      )
    ).id;

    let plan = await maybeOne(client, "SELECT id FROM public.route_plans WHERE mr_user_id = $1 AND plan_date = $2::date", [mr.id, today]);
    if (!plan) {
      // date_trunc('week', ...) is the ISO Monday, which route_plans_week_starts_monday requires.
      plan = await requireOne(
        client,
        `INSERT INTO public.route_plans (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at)
         VALUES ($1, $2, $3::date, date_trunc('week', $3::date)::date, 'WORKDAY', 'PUBLISHED', now())
         RETURNING id`,
        [mr.id, asm.id, today],
      );
    } else {
      // Make an existing dev plan renderable again; a route the MR already started is left alone.
      await client.query(
        `UPDATE public.route_plans
         SET day_type = 'WORKDAY', status = 'PUBLISHED', published_at = coalesce(published_at, now()), updated_at = now()
         WHERE id = $1`,
        [plan.id],
      );
    }

    const existingStops = await client.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM public.route_plan_stops WHERE route_plan_id = $1",
      [plan.id],
    );
    if (Number(existingStops.rows[0]?.n ?? 0) === 0) {
      for (const [index, stop] of ROUTE_STOPS.entries()) {
        const stopRow = await requireOne(
          client,
          `INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by)
           VALUES ($1, $2, 'ASM_PLANNED', $3) RETURNING id`,
          [plan.id, index + 1, asm.id],
        );
        if (stop.doctor !== undefined) {
          await client.query(
            "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id) VALUES ($1, 'DOCTOR', $2)",
            [stopRow.id, doctorId(stop.doctor)],
          );
        }
        if (stop.chemist !== undefined) {
          await client.query(
            "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, chemist_id) VALUES ($1, 'CHEMIST', $2)",
            [stopRow.id, chemistId(stop.chemist)],
          );
        }
        if (stop.linkedChemist !== undefined) {
          await client.query(
            "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, chemist_id, is_linked_chemist) VALUES ($1, 'CHEMIST', $2, true)",
            [stopRow.id, chemistId(stop.linkedChemist)],
          );
        }
      }
    }

    const counts = (
      await client.query<{ stops: string; targets: string }>(
        `SELECT count(DISTINCT s.id)::text AS stops, count(t.id)::text AS targets
         FROM public.route_plan_stops AS s
         LEFT JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
         WHERE s.route_plan_id = $1`,
        [plan.id],
      )
    ).rows[0];

    await client.query("COMMIT");

    return {
      credentials: {
        asm: { role: "ASM", fullName: STAFF.asm.fullName, email: STAFF.asm.email, employeeCode: asm.employee_code, temporaryPassword: asmPassword },
        mr: { role: "MR", fullName: STAFF.mr.fullName, email: STAFF.mr.email, employeeCode: mr.employee_code, temporaryPassword: mrPassword },
      },
      planDate: today,
      planId: plan.id,
      stops: Number(counts?.stops ?? 0),
      targets: Number(counts?.targets ?? 0),
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/* Runner                                                                      */
/* -------------------------------------------------------------------------- */

function printCredentials(result: DevSeedResult): void {
  // Deliberately process.stdout, not the pino logger: the logger redacts passwords and emails by design.
  const lines = [
    "",
    "Dev seed complete (development only; never printed in production).",
    `Route plan ${result.planId} for ${result.planDate} IST: ${result.stops} stops, ${result.targets} targets, PUBLISHED.`,
    "",
    "Log in with the employee code or the email:",
  ];
  for (const c of [result.credentials.asm, result.credentials.mr]) {
    lines.push(
      `  ${c.role.padEnd(3)}  ${c.fullName}`,
      `       employee code: ${c.employeeCode}`,
      `       email:         ${c.email}`,
      `       password:      ${c.temporaryPassword}`,
    );
  }
  lines.push("", "Passwords are rotated each time this script runs.", "");
  process.stdout.write(lines.join("\n"));
}

async function main(): Promise<void> {
  // Before any connection is opened, so a production environment is never even contacted.
  assertNotProduction();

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
    printCredentials(await seedDev(client));
  } finally {
    await pgClient.end();
  }
}

// Only when executed directly (tsx src/db/seed-dev.ts); importing this module for tests runs nothing.
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err: unknown) => {
    logger.error({ err }, "db:seed-dev failed");
    process.exitCode = 1;
  });
}
