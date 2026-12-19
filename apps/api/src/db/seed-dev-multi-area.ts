/**
 * Dev-only multi-Area fixture: `pnpm --filter @dravya/api seed:dev-multi-area`.
 *
 * Gives the dev MR (dev.mr@dravya.test) two more Areas in the DEV Zone next to DEV-TST-01 (Dev Jayanagar):
 *
 *   DEV-TST-02  Dev Basavanagudi  Micro-Areas Dev Gandhi Bazaar, Dev Bull Temple Road
 *               3 Doctors (Class A dispensing, Class B with an ACTIVE PRIMARY linked chemist, Class C), 2 Chemists
 *   DEV-TST-03  Dev Rajajinagar   Micro-Areas Dev 1st Block, Dev 3rd Block
 *               2 Doctors (one Class A), 1 Chemist
 *
 * and, when the MR already has today's (IST) PUBLISHED WORKDAY route that has not ended, appends two stops after
 * the last one: Basavanagudi (Dr. Kavya Iyengar + her linked Gandhi Bazaar Medicals) and Rajajinagar (Dr. Ramesh
 * Gowda). Stops are ASM_PLANNED before Start Route and ASM_MID_DAY after it, as the ASM would add them.
 *
 * Non-destructive and idempotent: rows are found by natural key before anything is created; no stop, visit,
 * password, DEV-TST-01 row or other Area assignment of the dev MR is changed or deleted. Re-running adds nothing.
 * `seed:today` rebuilds today's route from scratch, so run this script after it, not before.
 *
 * Prerequisite: `pnpm --filter @dravya/api db:seed-dev`. Runs over MIGRATION_DATABASE_URL (session pooler 5432)
 * like the other dev seeds. Refuses NODE_ENV=production.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import "../config/env.ts";
import { logger } from "../logger.ts";
import { pgConnectionParams } from "./connection.ts";
import type { DbClient } from "./types.ts";

/* -------------------------------------------------------------------------- */
/* Fixture definition                                                          */
/* -------------------------------------------------------------------------- */

/** Created by db:seed-dev. */
const DEV_MR_EMAIL = "dev.mr@dravya.test";
const DEV_REGION_CODE = "DEV";
const DEV_ZONE_NAME = "Dev Zone";
const DEV_BASE_AREA_CODE = "DEV-TST-01";
const DEV_AREA_SHORT_CODE = "TST";

interface DoctorSpec {
  fullName: string;
  specialty: string;
  qualification: string;
  category: "A" | "B" | "C";
  dispensing: boolean;
  clinicName: string;
  address: string;
  phone: string;
  microArea: 0 | 1;
  latitude: number;
  longitude: number;
}

interface ChemistSpec {
  name: string;
  ownerName: string;
  drugLicense: string;
  address: string;
  phone: string;
  microArea: 0 | 1;
  /** fullName of the Area doctor this chemist is the PRIMARY link of; null = independent. */
  linkedDoctor: string | null;
  latitude: number;
  longitude: number;
}

interface AreaSpec {
  code: string;
  sequence: number;
  name: string;
  microAreas: readonly [string, string];
  doctors: readonly DoctorSpec[];
  chemists: readonly ChemistSpec[];
  /** The one stop appended to today's route: a doctor, optionally with their linked chemist. */
  stop: { doctor: string; linkedChemist?: string };
}

const AREAS: readonly AreaSpec[] = [
  {
    code: "DEV-TST-02",
    sequence: 2,
    name: "Dev Basavanagudi",
    microAreas: ["Dev Gandhi Bazaar", "Dev Bull Temple Road"],
    doctors: [
      {
        fullName: "Dr. Suresh Hegde",
        specialty: "General Physician",
        qualification: "MBBS, MD",
        category: "A",
        dispensing: true,
        clinicName: "Hegde Family Clinic",
        address: "22, Gandhi Bazaar Main Road, Basavanagudi, Bengaluru",
        phone: "+919000000301",
        microArea: 0,
        latitude: 12.9452,
        longitude: 77.5718,
      },
      {
        fullName: "Dr. Kavya Iyengar",
        specialty: "Paediatrician",
        qualification: "MBBS, DCH",
        category: "B",
        dispensing: false,
        clinicName: "Iyengar Child Clinic",
        address: "41, DVG Road, Gandhi Bazaar, Basavanagudi, Bengaluru",
        phone: "+919000000302",
        microArea: 0,
        latitude: 12.9447,
        longitude: 77.5727,
      },
      {
        fullName: "Dr. Prakash Murthy",
        specialty: "Orthopaedic Surgeon",
        qualification: "MBBS, MS Ortho",
        category: "C",
        dispensing: false,
        clinicName: "Murthy Bone & Joint Clinic",
        address: "7, Bull Temple Road, Basavanagudi, Bengaluru",
        phone: "+919000000303",
        microArea: 1,
        latitude: 12.9424,
        longitude: 77.5683,
      },
    ],
    chemists: [
      {
        name: "Gandhi Bazaar Medicals",
        ownerName: "V. Srinivas",
        drugLicense: "KA-DEV-0201",
        address: "43, DVG Road, Gandhi Bazaar, Basavanagudi, Bengaluru",
        phone: "+919000000401",
        microArea: 0,
        linkedDoctor: "Dr. Kavya Iyengar",
        // About 40 m from Dr. Kavya Iyengar, well inside the 200 m link limit.
        latitude: 12.9449,
        longitude: 77.573,
      },
      {
        name: "Bull Temple Pharmacy",
        ownerName: "M. Raghavendra",
        drugLicense: "KA-DEV-0202",
        address: "15, Bull Temple Road, Basavanagudi, Bengaluru",
        phone: "+919000000402",
        microArea: 1,
        linkedDoctor: null,
        latitude: 12.942,
        longitude: 77.569,
      },
    ],
    stop: { doctor: "Dr. Kavya Iyengar", linkedChemist: "Gandhi Bazaar Medicals" },
  },
  {
    code: "DEV-TST-03",
    sequence: 3,
    name: "Dev Rajajinagar",
    microAreas: ["Dev 1st Block", "Dev 3rd Block"],
    doctors: [
      {
        fullName: "Dr. Ramesh Gowda",
        specialty: "Cardiologist",
        qualification: "MBBS, DM Cardiology",
        category: "A",
        dispensing: false,
        clinicName: "Gowda Heart Clinic",
        address: "112, 1st Block, Rajajinagar, Bengaluru",
        phone: "+919000000304",
        microArea: 0,
        latitude: 12.9946,
        longitude: 77.5552,
      },
      {
        fullName: "Dr. Shalini Prasad",
        specialty: "Dermatologist",
        qualification: "MBBS, MD Dermatology",
        category: "B",
        dispensing: false,
        clinicName: "Prasad Skin Care",
        address: "58, 3rd Block, Rajajinagar, Bengaluru",
        phone: "+919000000305",
        microArea: 1,
        latitude: 12.9882,
        longitude: 77.5528,
      },
    ],
    chemists: [
      {
        name: "Rajajinagar Medical Stores",
        ownerName: "P. Nagaraj",
        drugLicense: "KA-DEV-0203",
        address: "61, 3rd Block, Rajajinagar, Bengaluru",
        phone: "+919000000403",
        microArea: 1,
        linkedDoctor: null,
        latitude: 12.9885,
        longitude: 77.5532,
      },
    ],
    stop: { doctor: "Dr. Ramesh Gowda" },
  },
];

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
    throw new Error("seed:dev-multi-area refuses to run when NODE_ENV=production.");
  }
}

const RUN_SEED_DEV_FIRST = "Run `pnpm --filter @dravya/api db:seed-dev` first, then re-run seed:dev-multi-area.";

interface Context {
  mrId: string;
  asmId: string;
  rbmId: string;
  regionId: string;
  zoneId: string;
}

type Outcome = "created" | "verified";

/** Finds a row by natural key; inserts it (returning its id) when missing. */
async function findOrCreate(
  client: DbClient,
  find: { text: string; params: readonly unknown[] },
  create: { text: string; params: readonly unknown[] },
): Promise<{ id: string; outcome: Outcome }> {
  const existing = await maybeOne<{ id: string }>(client, find.text, find.params);
  if (existing) return { id: existing.id, outcome: "verified" };
  const created = await requireOne<{ id: string }>(client, create.text, create.params);
  return { id: created.id, outcome: "created" };
}

const REACTIVATE_SQL = {
  doctors: `UPDATE public.doctors
            SET status = 'ACTIVE', approved_by = coalesce(approved_by, $2), approved_at = coalesce(approved_at, now()),
                rejection_reason = NULL, updated_at = now()
            WHERE id = $1 AND status <> 'ACTIVE'`,
  chemists: `UPDATE public.chemists
             SET status = 'ACTIVE', approved_by = coalesce(approved_by, $2), approved_at = coalesce(approved_at, now()),
                 rejection_reason = NULL, updated_at = now()
             WHERE id = $1 AND status <> 'ACTIVE'`,
} as const;

/** A pending or inactive fixture entity is made ACTIVE again; nothing else on an existing row is touched. */
async function reactivate(client: DbClient, table: keyof typeof REACTIVATE_SQL, id: string, asmId: string): Promise<void> {
  await client.query(REACTIVATE_SQL[table], [id, asmId]);
}

/* -------------------------------------------------------------------------- */
/* Seed                                                                        */
/* -------------------------------------------------------------------------- */

export interface SeededArea {
  code: string;
  name: string;
  area: Outcome;
  assignment: Outcome;
  microAreas: { name: string; outcome: Outcome }[];
  doctors: { name: string; category: string; dispensing: boolean; outcome: Outcome }[];
  chemists: { name: string; linkedDoctor: string | null; outcome: Outcome }[];
}

export interface MultiAreaSeedResult {
  areas: SeededArea[];
  /** Area codes the dev MR actively holds after the run. */
  heldAreaCodes: string[];
  planDate: string;
  route:
    | { kind: "UPDATED"; planId: string; appended: { sequence: number; origin: string; label: string }[]; alreadyOnRoute: string[] }
    | { kind: "SKIPPED"; note: string };
}

async function loadContext(client: DbClient): Promise<Context> {
  const mr = await maybeOne<{ id: string; manager_id: string | null }>(
    client,
    "SELECT id, manager_id FROM public.users WHERE lower(email) = $1 AND role = 'MR' AND status = 'ACTIVE'",
    [DEV_MR_EMAIL],
  );
  if (!mr?.manager_id) throw new Error(`No ACTIVE dev MR (${DEV_MR_EMAIL}). ${RUN_SEED_DEV_FIRST}`);
  const asm = await maybeOne<{ id: string }>(
    client,
    "SELECT id FROM public.users WHERE id = $1 AND role = 'ASM' AND status = 'ACTIVE'",
    [mr.manager_id],
  );
  if (!asm) throw new Error(`The dev MR does not report to an ACTIVE ASM. ${RUN_SEED_DEV_FIRST}`);

  const region = await maybeOne<{ id: string; rbm_id: string | null }>(
    client,
    `SELECT c.id, r.rbm_id
     FROM public.cities AS c
     LEFT JOIN public.region_rbm_assignments AS r ON r.city_id = c.id
     WHERE c.code = $1`,
    [DEV_REGION_CODE],
  );
  if (!region?.rbm_id) throw new Error(`No ${DEV_REGION_CODE} Region with an RBM. ${RUN_SEED_DEV_FIRST}`);

  const zone = await maybeOne<{ id: string; asm_id: string | null }>(
    client,
    "SELECT id, asm_id FROM public.zones WHERE city_id = $1 AND name = $2",
    [region.id, DEV_ZONE_NAME],
  );
  if (!zone) throw new Error(`No "${DEV_ZONE_NAME}" in the ${DEV_REGION_CODE} Region. ${RUN_SEED_DEV_FIRST}`);
  if (zone.asm_id !== asm.id) throw new Error(`"${DEV_ZONE_NAME}" is not held by the dev MR's ASM. ${RUN_SEED_DEV_FIRST}`);

  const base = await maybeOne<{ id: string }>(
    client,
    "SELECT id FROM public.areas WHERE code = $1 AND zone_id = $2",
    [DEV_BASE_AREA_CODE, zone.id],
  );
  if (!base) throw new Error(`No Area ${DEV_BASE_AREA_CODE} in "${DEV_ZONE_NAME}". ${RUN_SEED_DEV_FIRST}`);

  return { mrId: mr.id, asmId: asm.id, rbmId: region.rbm_id, regionId: region.id, zoneId: zone.id };
}

async function seedArea(client: DbClient, ctx: Context, spec: AreaSpec): Promise<SeededArea & { ids: Map<string, string> }> {
  const existingArea = await maybeOne<{ id: string; zone_id: string | null }>(
    client,
    "SELECT id, zone_id FROM public.areas WHERE code = $1",
    [spec.code],
  );
  if (existingArea && existingArea.zone_id !== ctx.zoneId) {
    throw new Error(`Area ${spec.code} already exists outside "${DEV_ZONE_NAME}"; refusing to move it.`);
  }
  const area = existingArea
    ? { id: existingArea.id, outcome: "verified" as const }
    : {
        id: (
          await requireOne<{ id: string }>(
            client,
            `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [ctx.regionId, ctx.zoneId, spec.name, spec.code, DEV_AREA_SHORT_CODE, spec.sequence, ctx.rbmId],
          )
        ).id,
        outcome: "created" as const,
      };

  const microAreas: SeededArea["microAreas"] = [];
  const microAreaIds: string[] = [];
  for (const name of spec.microAreas) {
    const micro = await findOrCreate(
      client,
      { text: "SELECT id FROM public.micro_areas WHERE area_id = $1 AND name = $2", params: [area.id, name] },
      { text: "INSERT INTO public.micro_areas (area_id, name, created_by) VALUES ($1, $2, $3) RETURNING id", params: [area.id, name, ctx.rbmId] },
    );
    microAreas.push({ name, outcome: micro.outcome });
    microAreaIds.push(micro.id);
  }

  // One active MR per Area: an Area this fixture owns is handed to the dev MR; the MR's other Areas are untouched.
  const holder = await maybeOne<{ id: string; mr_user_id: string }>(
    client,
    "SELECT id, mr_user_id FROM public.area_assignments WHERE area_id = $1 AND unassigned_at IS NULL",
    [area.id],
  );
  let assignment: Outcome = "verified";
  if (holder?.mr_user_id !== ctx.mrId) {
    if (holder) {
      await client.query("UPDATE public.area_assignments SET unassigned_at = now(), unassigned_by = $2 WHERE id = $1", [holder.id, ctx.asmId]);
    }
    await client.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [area.id, ctx.mrId, ctx.asmId]);
    assignment = "created";
  }

  const ids = new Map<string, string>();
  const doctors: SeededArea["doctors"] = [];
  for (const doctor of spec.doctors) {
    const microAreaId = microAreaIds[doctor.microArea]!;
    const row = await findOrCreate(
      client,
      {
        text: "SELECT id FROM public.doctors WHERE micro_area_id = $1 AND full_name = $2 AND status <> 'REJECTED'",
        params: [microAreaId, doctor.fullName],
      },
      {
        text: `INSERT INTO public.doctors
                 (full_name, phone, specialty, qualification, category, facility_type, is_dispensing, micro_area_id, address,
                  clinic_name, latitude, longitude, pin_accuracy_meters, pin_captured_at,
                  status, submitted_by_role, created_by, approved_by, approved_at)
               VALUES ($1, $2, $3, $4, $5::public.doctor_category, 'FRONT_DOOR', $6, $7, $8,
                       $9, $10, $11, 8, now(),
                       'ACTIVE', 'MR', $12, $13, now())
               RETURNING id`,
        params: [
          doctor.fullName, doctor.phone, doctor.specialty, doctor.qualification, doctor.category, doctor.dispensing,
          microAreaId, doctor.address, doctor.clinicName, doctor.latitude, doctor.longitude, ctx.mrId, ctx.asmId,
        ],
      },
    );
    if (row.outcome === "verified") await reactivate(client, "doctors", row.id, ctx.asmId);
    ids.set(doctor.fullName, row.id);
    doctors.push({ name: doctor.fullName, category: doctor.category, dispensing: doctor.dispensing, outcome: row.outcome });
  }

  const chemists: SeededArea["chemists"] = [];
  for (const chemist of spec.chemists) {
    const microAreaId = microAreaIds[chemist.microArea]!;
    const row = await findOrCreate(
      client,
      {
        text: "SELECT id FROM public.chemists WHERE micro_area_id = $1 AND name = $2 AND status <> 'REJECTED'",
        params: [microAreaId, chemist.name],
      },
      {
        text: `INSERT INTO public.chemists
                 (name, owner_name, phone, micro_area_id, address, drug_license_number,
                  latitude, longitude, pin_accuracy_meters, pin_captured_at,
                  status, submitted_by_role, created_by, approved_by, approved_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 8, now(), 'ACTIVE', 'MR', $9, $10, now())
               RETURNING id`,
        params: [
          chemist.name, chemist.ownerName, chemist.phone, microAreaId, chemist.address, chemist.drugLicense,
          chemist.latitude, chemist.longitude, ctx.mrId, ctx.asmId,
        ],
      },
    );
    if (row.outcome === "verified") await reactivate(client, "chemists", row.id, ctx.asmId);
    ids.set(chemist.name, row.id);

    // Links live in doctor_chemist_links (chemists.linked_doctor_id mirrors them by trigger); the database measures distance.
    if (chemist.linkedDoctor !== null) {
      const doctorId = ids.get(chemist.linkedDoctor);
      if (!doctorId) throw new Error(`${chemist.name} links to ${chemist.linkedDoctor}, who is not a doctor of ${spec.code}.`);
      await client.query(
        `INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, status, requested_by, approved_by, approved_at)
         SELECT $1, $2,
                CASE WHEN EXISTS (SELECT 1 FROM public.doctor_chemist_links AS p
                                  WHERE p.doctor_id = $1 AND p.link_tier = 'PRIMARY' AND p.status = 'ACTIVE')
                     THEN 'SECONDARY' ELSE 'PRIMARY' END,
                'ACTIVE', $3, $4, now()
         WHERE NOT EXISTS (SELECT 1 FROM public.doctor_chemist_links AS l
                           WHERE l.doctor_id = $1 AND l.chemist_id = $2 AND l.status <> 'REJECTED')`,
        [doctorId, row.id, ctx.mrId, ctx.asmId],
      );
    }
    chemists.push({ name: chemist.name, linkedDoctor: chemist.linkedDoctor, outcome: row.outcome });
  }

  return { code: spec.code, name: spec.name, area: area.outcome, assignment, microAreas, doctors, chemists, ids };
}

/** Appends each Area's stop after the last one when none of its targets is on today's route yet. */
async function appendTodayStops(
  client: DbClient,
  ctx: Context,
  today: string,
  seeded: readonly { spec: AreaSpec; ids: Map<string, string> }[],
): Promise<MultiAreaSeedResult["route"]> {
  const plan = await maybeOne<{ id: string; day_type: string; route_started_at: Date | null; route_ended_at: Date | null }>(
    client,
    `SELECT id, day_type::text AS day_type, route_started_at, route_ended_at
     FROM public.route_plans
     WHERE mr_user_id = $1 AND plan_date = $2::date AND status = 'PUBLISHED'`,
    [ctx.mrId, today],
  );
  if (!plan) {
    return { kind: "SKIPPED", note: `No PUBLISHED route for ${today} IST yet: run seed:today (or db:seed-dev), then re-run this script.` };
  }
  if (plan.day_type !== "WORKDAY") return { kind: "SKIPPED", note: `Today's route is a ${plan.day_type} day; stops can only be added to a WORKDAY.` };
  if (plan.route_ended_at) return { kind: "SKIPPED", note: "Today's route has already ended; no stops were appended." };

  // Mirrors the ASM rule: planned before Start Route, mid-day additions once the route is live.
  const origin = plan.route_started_at ? "ASM_MID_DAY" : "ASM_PLANNED";
  const appended: { sequence: number; origin: string; label: string }[] = [];
  const alreadyOnRoute: string[] = [];

  for (const { spec, ids } of seeded) {
    const doctorId = ids.get(spec.stop.doctor)!;
    const chemistId = spec.stop.linkedChemist ? ids.get(spec.stop.linkedChemist)! : null;
    const label = `${spec.name}: ${spec.stop.doctor}${spec.stop.linkedChemist ? ` + ${spec.stop.linkedChemist} (linked)` : ""}`;

    const onRoute = await maybeOne<{ id: string }>(
      client,
      `SELECT t.id
       FROM public.route_stop_targets AS t
       JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
       WHERE s.route_plan_id = $1 AND (t.doctor_id = $2 OR t.chemist_id = $3)
       LIMIT 1`,
      [plan.id, doctorId, chemistId],
    );
    if (onRoute) {
      alreadyOnRoute.push(label);
      continue;
    }

    const { sequence } = await requireOne<{ sequence: number }>(
      client,
      "SELECT coalesce(max(sequence), 0)::int + 1 AS sequence FROM public.route_plan_stops WHERE route_plan_id = $1",
      [plan.id],
    );
    const stop = await requireOne<{ id: string }>(
      client,
      "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by) VALUES ($1, $2, $3::public.stop_origin, $4) RETURNING id",
      [plan.id, sequence, origin, ctx.asmId],
    );
    await client.query("INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id) VALUES ($1, 'DOCTOR', $2)", [stop.id, doctorId]);
    if (chemistId) {
      await client.query(
        "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, chemist_id, is_linked_chemist) VALUES ($1, 'CHEMIST', $2, true)",
        [stop.id, chemistId],
      );
    }
    appended.push({ sequence, origin, label });
  }

  return { kind: "UPDATED", planId: plan.id, appended, alreadyOnRoute };
}

/** One transaction on an owner-level connection. Exported for the PGlite test harness. */
export async function seedDevMultiArea(client: DbClient): Promise<MultiAreaSeedResult> {
  assertNotProduction();

  await client.query("BEGIN");
  try {
    const ctx = await loadContext(client);

    const seeded: { spec: AreaSpec; ids: Map<string, string> }[] = [];
    const areas: SeededArea[] = [];
    for (const spec of AREAS) {
      const { ids, ...area } = await seedArea(client, ctx, spec);
      seeded.push({ spec, ids });
      areas.push(area);
    }

    const { today } = await requireOne<{ today: string }>(
      client,
      "SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS today",
      [],
    );
    const route = await appendTodayStops(client, ctx, today, seeded);

    const held = await client.query<{ code: string }>(
      `SELECT a.code
       FROM public.area_assignments AS aa JOIN public.areas AS a ON a.id = aa.area_id
       WHERE aa.mr_user_id = $1 AND aa.unassigned_at IS NULL
       ORDER BY a.code`,
      [ctx.mrId],
    );

    await client.query("COMMIT");
    return { areas, heldAreaCodes: held.rows.map((row) => row.code), planDate: today, route };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/* Runner                                                                      */
/* -------------------------------------------------------------------------- */

function printSummary(result: MultiAreaSeedResult): void {
  // process.stdout, like the other dev seeds: a terminal report for the developer, not an application log.
  const lines = ["", "Multi-Area dev seed complete (development only).", ""];
  for (const area of result.areas) {
    lines.push(`  ${area.code}  ${area.name}  (area ${area.area}, MR assignment ${area.assignment})`);
    for (const micro of area.microAreas) lines.push(`    Micro-Area  ${micro.name}  [${micro.outcome}]`);
    for (const doctor of area.doctors) {
      lines.push(`    Doctor      ${doctor.name}  Class ${doctor.category}${doctor.dispensing ? ", dispensing" : ""}  [${doctor.outcome}]`);
    }
    for (const chemist of area.chemists) {
      lines.push(`    Chemist     ${chemist.name}${chemist.linkedDoctor ? `  linked to ${chemist.linkedDoctor}` : ""}  [${chemist.outcome}]`);
    }
  }
  lines.push("", `${DEV_MR_EMAIL} now holds: ${result.heldAreaCodes.join(", ")}`, "");

  if (result.route.kind === "SKIPPED") {
    lines.push(`Today's route (${result.planDate} IST): ${result.route.note}`);
  } else {
    lines.push(`Today's route ${result.route.planId} (${result.planDate} IST): existing stops and visits left as they are.`);
    for (const stop of result.route.appended) lines.push(`  Appended stop ${stop.sequence} (${stop.origin})  ${stop.label}`);
    for (const label of result.route.alreadyOnRoute) lines.push(`  Already on the route  ${label}`);
    if (result.route.appended.length > 0) lines.push("On the phone: pull to refresh Home so the morning prefetch picks up the new stops.");
  }
  lines.push(
    "",
    "Passwords were not touched. Do not re-run seed:today if you want to keep today's mixed route:",
    "it deletes every stop of today's plan and rebuilds the Jayanagar-only route.",
    "",
  );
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
    printSummary(await seedDevMultiArea(client));
  } finally {
    await pgClient.end();
  }
}

// Only when executed directly (tsx src/db/seed-dev-multi-area.ts); importing this module for tests runs nothing.
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err: unknown) => {
    logger.error({ err }, "seed:dev-multi-area failed");
    process.exitCode = 1;
  });
}
