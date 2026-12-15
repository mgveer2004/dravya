/**
 * Dev-only Live Route Tracker fixture: `pnpm --filter @dravya/api seed:today`.
 *
 * Rebuilds today's (IST) route for the dev MR of Area DEV-TST-01 around one anchor. The same doctors, chemists,
 * products and launch survey are seeded either way; only the anchor, the spacing and the street addresses change.
 *
 *   SEED_LOCATION=adakamaranahalli   (default) home desk, 12.9467311, 77.5700895
 *     Dr. Ananya Sharma, Dr. Meera Nair, Dr. Karthik Shetty and Lakshmi Medicals sit 8–19 m from the anchor,
 *     inside the 50 m doorstep, so a check-in unlocks from home. The other stops sit 58–74 m down the street.
 *   SEED_LOCATION=gandhibazaar       Jayanagar / Gandhi Bazaar desk, 12.9285, 77.5835, with the original
 *     spread (35 m, 45 m, 70 m, 220 m, 360 m, 480 m) and the Jayanagar addresses.
 *
 * `SEED_LAT` / `SEED_LNG` (set both) override the preset anchor without changing spacing or addresses — e.g.
 * office: `SEED_LAT=12.9285 SEED_LNG=77.5835 seed:today`. Same as legacy `SEED_ANCHOR_LAT` / `SEED_ANCHOR_LNG`.
 * `--lat` / `--lng` win over env.
 *
 * Adakamaranahalli spacing (0 = north, 90 = east):
 *
 *   Stop 1    8 m north      Dr. Ananya Sharma
 *   Stop 2   58 m east       Dr. Vikram Rao
 *            15 m south      + Lakshmi Medicals (PRIMARY chemist, inside the doorstep)
 *   Stop 3   12 m east       Dr. Meera Nair
 *   Stop 4   68 m west       City Care Hospital MAIN_GATE: Dr. Meera Iyer + Dr. Arjun Menon
 *   Stop 5   19 m west       Dr. Karthik Shetty
 *
 * Not on the route, but ACTIVE in the same Micro-Area for the `+ Add Stop` picker:
 *
 *   Extra    74 m northeast  Dr. Sunita Kulkarni
 *   Extra    62 m south-southwest Ganesh Pharmacy (chemist, no link)
 *
 * Gandhi Bazaar keeps the original spread:
 *
 *   Stop 1   35 m north      Dr. Ananya Sharma (FRONT_DOOR)             -> immediate arrival (<= 120 m) + 60 s dwell (<= 50 m)
 *   Stop 2   45 m east       Dr. Vikram Rao (FRONT_DOOR)                -> dual-pin linked stop nearby
 *            70 m east       + Lakshmi Medicals (his PRIMARY chemist)
 *   Stop 3   220 m south     Dr. Meera Nair (FRONT_DOOR)                -> outside the 120 m circle: EN_ROUTE, GO, Target-Pick Divert
 *   Stop 4   360 m west      City Care Hospital MAIN_GATE: Dr. Meera Iyer (gate) + Dr. Arjun Menon (joins the gate pin)
 *                                                                       -> stays planned / distant (> 250 m)
 *   Stop 5   480 m northeast Dr. Karthik Shetty (FRONT_DOOR)            -> jump straight to the last stop (> 350 m)
 *   Extra    200 m southeast Dr. Sunita Kulkarni
 *   Extra    280 m northwest Ganesh Pharmacy
 *
 * Visit-form fixtures (idempotent, stamped after links so a link cannot clear a dispensing doctor):
 *   Dr. Ananya Sharma   Visit 1 of 9, dispensing (clinic stock + personal order)
 *   Dr. Meera Nair      Visit 4 of 9
 *   Dr. Karthik Shetty  Visit 8 of 9, no WhatsApp number
 *   6 active products, and one Dravya-ImmunoKids Launch survey for the MR's areas
 *
 * The plan is PUBLISHED, WORKDAY and a Joint Visit Day with the MR's ASM. With no env and no flags the anchor
 * is the home desk above. Set `SEED_LOCATION=gandhibazaar` or `SEED_LAT` / `SEED_LNG` for the office.
 *
 * Re-runnable at any time: entities are found by name in the MR's Micro-Area and their pins moved to the new
 * layout; an existing plan for today keeps its id but loses every stop (visits, alerts and joint-visit cards
 * cascade away) and its Start Route / Start Navigation / End Route stamps plus eod_note, so the day can be replayed from scratch.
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

/** Jayanagar desk, kept intact for `SEED_LOCATION=gandhibazaar`. */
export const GANDHI_BAZAAR_ORIGIN: Readonly<Point> = Object.freeze({ latitude: 12.9285, longitude: 77.5835 });

/** Default home-desk anchor for `seed:today` (tight doorstep ring layout). */
export const ADAKAMARANAHALLI_ORIGIN: Readonly<Point> = Object.freeze({ latitude: 12.9467311, longitude: 77.5700895 });

/** What `seed:today` uses when no anchor is passed. */
export const DEFAULT_ORIGIN: Readonly<Point> = ADAKAMARANAHALLI_ORIGIN;

export const SEED_LOCATIONS = ["adakamaranahalli", "gandhibazaar"] as const;
export type SeedLocationName = (typeof SEED_LOCATIONS)[number];

export interface TodayRouteSeed {
  location: SeedLocationName;
  origin: Point;
}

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
    fullName: "Dr. Meera Nair",
    specialty: "Gynaecologist",
    qualification: "MBBS, MS OBG",
    category: "B",
    facilityType: "FRONT_DOOR",
    clinicName: "Nair Women's Clinic",
    address: "58, 5th Block, Jayanagar, Bengaluru",
    phone: "+919000000115",
  },
  karthik: {
    fullName: "Dr. Karthik Shetty",
    specialty: "Pulmonologist",
    qualification: "MBBS, MD Pulmonary Medicine",
    category: "A",
    facilityType: "FRONT_DOOR",
    clinicName: "Shetty Chest Clinic",
    address: "12, 6th Block, Jayanagar, Bengaluru",
    phone: "+919000000116",
  },
  sunita: {
    fullName: "Dr. Sunita Kulkarni",
    specialty: "Paediatrician",
    qualification: "MBBS, DCH",
    category: "C",
    facilityType: "FRONT_DOOR",
    clinicName: "Kulkarni Child Care",
    address: "47, 4th Block, Jayanagar, Bengaluru",
    phone: "+919000000117",
  },
  gateOwner: {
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

interface ChemistSpec {
  name: string;
  ownerName: string;
  drugLicense: string;
  address: string;
  phone: string;
}

const CHEMISTS = {
  lakshmi: {
    name: "Lakshmi Medicals",
    ownerName: "S. Lakshmi",
    drugLicense: "KA-DEV-0101",
    address: "36, 4th Block, Jayanagar, Bengaluru",
    phone: "+919000000211",
  },
  ganesh: {
    name: "Ganesh Pharmacy",
    ownerName: "R. Ganesh",
    drugLicense: "KA-DEV-0102",
    address: "63, 4th Block, Jayanagar, Bengaluru",
    phone: "+919000000212",
  },
} as const satisfies Record<string, ChemistSpec>;

interface Spot {
  meters: number;
  bearing: number;
}

interface RouteLayout {
  stop1Doctor: Spot;
  stop2Doctor: Spot;
  stop2Chemist: Spot;
  stop3Doctor: Spot;
  stop4Gate: Spot;
  stop5Doctor: Spot;
  extraDoctor: Spot;
  extraChemist: Spot;
}

/**
 * Home ring. Ananya, Meera Nair, Karthik and Lakshmi Medicals are 8–19 m from the door (inside the 50 m dwell).
 * Vikram, the hospital gate and the two ad-hoc extras are 58–74 m along the street, still inside 80 m, so the
 * map separates them and a doorstep unlock does not open every stop at once. Vikram stays about 60 m from
 * Lakshmi, inside the 200 m link limit.
 */
const ADAKAMARANAHALLI_LAYOUT: RouteLayout = {
  stop1Doctor: { meters: 8, bearing: 0 },
  stop3Doctor: { meters: 12, bearing: 90 },
  stop2Chemist: { meters: 15, bearing: 180 },
  stop5Doctor: { meters: 19, bearing: 270 },
  stop2Doctor: { meters: 58, bearing: 90 },
  extraChemist: { meters: 62, bearing: 200 },
  stop4Gate: { meters: 68, bearing: 270 },
  extraDoctor: { meters: 74, bearing: 45 },
};

/** Office spread. Distances and bearings are the original Gandhi Bazaar / Jayanagar fixture. */
const GANDHI_BAZAAR_LAYOUT: RouteLayout = {
  stop1Doctor: { meters: 35, bearing: 0 },
  stop2Doctor: { meters: 45, bearing: 90 },
  // 25 m beyond Dr. Vikram Rao, so the pair is a tight dual-pin stop, well inside the 200 m link limit.
  stop2Chemist: { meters: 70, bearing: 90 },
  stop3Doctor: { meters: 220, bearing: 180 },
  stop4Gate: { meters: 360, bearing: 270 },
  stop5Doctor: { meters: 480, bearing: 45 },
  extraDoctor: { meters: 200, bearing: 135 },
  extraChemist: { meters: 280, bearing: 315 },
};

const LAYOUT_BY_LOCATION: Record<SeedLocationName, RouteLayout> = {
  adakamaranahalli: ADAKAMARANAHALLI_LAYOUT,
  gandhibazaar: GANDHI_BAZAAR_LAYOUT,
};

/** Street addresses shown for the Adakamaranahalli anchor. Gandhi Bazaar keeps the Jayanagar strings on the specs. */
const ADAKAMARANAHALLI_DOCTOR_ADDRESSES: Record<keyof typeof DOCTORS, string> = {
  ananya: "8, Temple Street, near Shri Maruthi Saidhama Temple, Adakamaranahalli, Bengaluru",
  vikram: "42, Temple Street, Adakamaranahalli, Bengaluru",
  meera: "15, Temple Street, Adakamaranahalli, Bengaluru",
  karthik: "6, Temple Street, Adakamaranahalli, Bengaluru",
  sunita: "28, Dasanapura Road, Adakamaranahalli, Bengaluru",
  gateOwner: "City Care Hospital, Dasanapura Main Road, Adakamaranahalli, Bengaluru",
  arjun: "City Care Hospital, Dasanapura Main Road, Adakamaranahalli, Bengaluru",
};

const ADAKAMARANAHALLI_CHEMIST_ADDRESSES: Record<keyof typeof CHEMISTS, string> = {
  lakshmi: "18, Temple Street, near Shri Maruthi Saidhama Temple, Adakamaranahalli, Bengaluru",
  ganesh: "35, Dasanapura Road, Adakamaranahalli, Bengaluru",
};

function doctorsFor(location: SeedLocationName): { [K in keyof typeof DOCTORS]: DoctorSpec } {
  if (location === "gandhibazaar") return DOCTORS;
  return {
    ananya: { ...DOCTORS.ananya, address: ADAKAMARANAHALLI_DOCTOR_ADDRESSES.ananya },
    vikram: { ...DOCTORS.vikram, address: ADAKAMARANAHALLI_DOCTOR_ADDRESSES.vikram },
    meera: { ...DOCTORS.meera, address: ADAKAMARANAHALLI_DOCTOR_ADDRESSES.meera },
    karthik: { ...DOCTORS.karthik, address: ADAKAMARANAHALLI_DOCTOR_ADDRESSES.karthik },
    sunita: { ...DOCTORS.sunita, address: ADAKAMARANAHALLI_DOCTOR_ADDRESSES.sunita },
    gateOwner: { ...DOCTORS.gateOwner, address: ADAKAMARANAHALLI_DOCTOR_ADDRESSES.gateOwner },
    arjun: { ...DOCTORS.arjun, address: ADAKAMARANAHALLI_DOCTOR_ADDRESSES.arjun },
  };
}

function chemistsFor(location: SeedLocationName): { [K in keyof typeof CHEMISTS]: ChemistSpec } {
  if (location === "gandhibazaar") return CHEMISTS;
  return {
    lakshmi: { ...CHEMISTS.lakshmi, address: ADAKAMARANAHALLI_CHEMIST_ADDRESSES.lakshmi },
    ganesh: { ...CHEMISTS.ganesh, address: ADAKAMARANAHALLI_CHEMIST_ADDRESSES.ganesh },
  };
}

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
         latitude = $4, longitude = $5, address = $6, pin_captured_at = now(),
         status = 'ACTIVE', approved_by = coalesce(approved_by, $7), approved_at = coalesce(approved_at, now()),
         rejection_reason = NULL, updated_at = now()
     WHERE id = $1`,
    [existing.id, spec.facilityType, gateId, pin.latitude, pin.longitude, spec.address, ctx.asmId],
  );
  return existing.id;
}

async function upsertChemist(client: DbClient, ctx: Context, spec: ChemistSpec, pin: Point): Promise<string> {
  const existing = await maybeOne<{ id: string }>(
    client,
    "SELECT id FROM public.chemists WHERE micro_area_id = $1 AND name = $2 AND status <> 'REJECTED'",
    [ctx.microAreaId, spec.name],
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
        spec.name, spec.ownerName, spec.phone, ctx.microAreaId, spec.address, spec.drugLicense,
        pin.latitude, pin.longitude, ctx.mrId, ctx.asmId,
      ],
    );
    return created.id;
  }
  await client.query(
    `UPDATE public.chemists
     SET latitude = $2, longitude = $3, address = $4, pin_captured_at = now(),
         status = 'ACTIVE', approved_by = coalesce(approved_by, $5), approved_at = coalesce(approved_at, now()),
         rejection_reason = NULL, updated_at = now()
     WHERE id = $1`,
    [existing.id, pin.latitude, pin.longitude, spec.address, ctx.asmId],
  );
  return existing.id;
}

const VISIT_PRODUCTS = [
  { name: "Dravya Respira 5", packaging: "10 tablets strip", category: "Respiratory", competitors: ["Cipla", "Sun Pharma", "Mankind", "Macleods"] },
  { name: "Dravya ImmunoKids", packaging: "60 ml syrup", category: "Paediatric", competitors: ["Cipla", "Sun Pharma", "Mankind", "Macleods"] },
  { name: "Dravya GynaeCare", packaging: "10 tablets", category: "Gynaecology", competitors: ["Sun Pharma", "Mankind", "Cipla"] },
  { name: "Dravya Amlo 5", packaging: "10 x 10 tablets", category: "General", competitors: ["Cipla", "Sun Pharma", "Mankind", "Macleods"] },
  { name: "Dravya Metfo 500", packaging: "15 tablets strip", category: "General", competitors: ["Sun Pharma", "Mankind", "Macleods", "Cipla"] },
  { name: "Dravya Fevercalm", packaging: "60 ml syrup", category: "Paediatric", competitors: ["Cipla", "Mankind", "Macleods"] },
] as const;

const LAUNCH_SURVEY_TITLE = "Dravya-ImmunoKids Launch";

/**
 * Resets the profiling stage, dispensing flag and WhatsApp number. Called after chemist links: inserting a link
 * forces `is_dispensing` off, so the dispensing doctor is stamped only once that trigger has run.
 */
async function stampDoctorProfile(client: DbClient, doctorId: string, stage: number, dispensing: boolean): Promise<void> {
  await client.query(
    `UPDATE public.doctors
     SET completed_visit_stage = $2, is_dispensing = $3, whatsapp_number = NULL, updated_at = now()
     WHERE id = $1`,
    [doctorId, stage, dispensing],
  );
}

async function seedVisitProducts(client: DbClient): Promise<void> {
  for (const product of VISIT_PRODUCTS) {
    await client.query(
      `INSERT INTO public.products (name, packaging, category, default_competitors, is_active)
       VALUES ($1, $2, $3, $4::jsonb, true)
       ON CONFLICT (name, packaging) DO UPDATE
         SET category = EXCLUDED.category,
             default_competitors = EXCLUDED.default_competitors,
             is_active = true,
             updated_at = now()`,
      [product.name, product.packaging, product.category, JSON.stringify(product.competitors)],
    );
  }
}

/** One active launch survey for every area the dev MR currently holds. Older overlapping campaigns are turned off. */
async function seedLaunchSurvey(client: DbClient, mrId: string): Promise<void> {
  const areas = await client.query<{ id: string }>(
    "SELECT area_id AS id FROM public.area_assignments WHERE mr_user_id = $1 AND unassigned_at IS NULL",
    [mrId],
  );
  const areaIds = areas.rows.map((row) => row.id);
  if (areaIds.length === 0) throw new Error("The dev MR has no active area assignment for the launch survey.");

  await client.query(
    `UPDATE public.launch_surveys
     SET is_active = false
     WHERE is_active = true
       AND title <> $2
       AND EXISTS (
         SELECT 1
         FROM jsonb_array_elements_text(area_ids) AS area(id)
         WHERE area.id = ANY ($1::text[])
       )`,
    [areaIds, LAUNCH_SURVEY_TITLE],
  );

  const existing = await maybeOne<{ id: string }>(
    client,
    "SELECT id FROM public.launch_surveys WHERE title = $1 ORDER BY created_at LIMIT 1",
    [LAUNCH_SURVEY_TITLE],
  );
  const areaJson = JSON.stringify(areaIds);
  const survey = existing
    ? existing
    : await requireOne<{ id: string }>(
        client,
        `INSERT INTO public.launch_surveys
           (title, product_name, category_name, area_ids, starts_at, ends_at, is_active)
         VALUES ($1, 'Dravya ImmunoKids', 'Paediatric Immunity Syrup', $2::jsonb,
                 now() - interval '7 days', now() + interval '30 days', true)
         RETURNING id`,
        [LAUNCH_SURVEY_TITLE, areaJson],
      );
  if (existing) {
    await client.query(
      `UPDATE public.launch_surveys
       SET product_name = 'Dravya ImmunoKids', category_name = 'Paediatric Immunity Syrup', area_ids = $2::jsonb,
           starts_at = now() - interval '7 days', ends_at = now() + interval '30 days', is_active = true
       WHERE id = $1`,
      [survey.id, areaJson],
    );
  }
  await client.query("DELETE FROM public.chemist_survey_responses WHERE survey_id = $1", [survey.id]);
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
  location: SeedLocationName;
  origin: Point;
  stops: { sequence: number; label: string; pin: Point; meters: number }[];
  /** ACTIVE Area entities left off the route for the `+ Add Stop` picker. */
  extras: { label: string; pin: Point; meters: number }[];
}

const DEFAULT_SEED: TodayRouteSeed = { location: "adakamaranahalli", origin: ADAKAMARANAHALLI_ORIGIN };

/** One transaction on an owner-level connection. Exported for the PGlite test harness. */
export async function seedTodayRoute(client: DbClient, seed: TodayRouteSeed = DEFAULT_SEED): Promise<TodayRouteResult> {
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
    const { location, origin } = seed;
    const layout = LAYOUT_BY_LOCATION[location];
    const doctors = doctorsFor(location);
    const chemists = chemistsFor(location);

    /* ---- Entities, pinned around the origin -------------------------------------------------------------- */
    const pinAt = (spot: Spot) => offsetPoint(origin, spot.meters, spot.bearing);
    const ananyaPin = pinAt(layout.stop1Doctor);
    const vikramPin = pinAt(layout.stop2Doctor);
    const lakshmiPin = pinAt(layout.stop2Chemist);
    const meeraPin = pinAt(layout.stop3Doctor);
    const gatePin = pinAt(layout.stop4Gate);
    const karthikPin = pinAt(layout.stop5Doctor);
    const sunitaPin = pinAt(layout.extraDoctor);
    const ganeshPin = pinAt(layout.extraChemist);

    const ananyaId = await upsertDoctor(client, ctx, doctors.ananya, ananyaPin, null);
    const vikramId = await upsertDoctor(client, ctx, doctors.vikram, vikramPin, null);
    const lakshmiId = await upsertChemist(client, ctx, chemists.lakshmi, lakshmiPin);
    await ensurePrimaryLink(client, ctx, vikramId, lakshmiId);
    const meeraId = await upsertDoctor(client, ctx, doctors.meera, meeraPin, null);
    const gateOwnerId = await upsertDoctor(client, ctx, doctors.gateOwner, gatePin, null);
    const arjunId = await upsertDoctor(client, ctx, doctors.arjun, gatePin, gateOwnerId);
    const karthikId = await upsertDoctor(client, ctx, doctors.karthik, karthikPin, null);
    // Ad-Hoc picker extras: ACTIVE in the Area, never given a stop.
    const sunitaId = await upsertDoctor(client, ctx, doctors.sunita, sunitaPin, null);
    await upsertChemist(client, ctx, chemists.ganesh, ganeshPin);

    // After links: a new chemist link clears is_dispensing, so the dispensing doctor is stamped here.
    await stampDoctorProfile(client, ananyaId, 0, true);
    await stampDoctorProfile(client, vikramId, 0, false);
    await stampDoctorProfile(client, meeraId, 3, false);
    await stampDoctorProfile(client, gateOwnerId, 0, false);
    await stampDoctorProfile(client, arjunId, 0, false);
    await stampDoctorProfile(client, karthikId, 7, false);
    await stampDoctorProfile(client, sunitaId, 0, false);
    await seedVisitProducts(client);
    await seedLaunchSurvey(client, mr.id);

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
             route_started_at = NULL, navigation_started_at = NULL, route_ended_at = NULL, eod_note = NULL, updated_at = now()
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
      { targets: [{ doctorId: meeraId }] },
      { targets: [{ doctorId: gateOwnerId }, { doctorId: arjunId }] },
      { targets: [{ doctorId: karthikId }] },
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
      location,
      origin,
      stops: [
        { sequence: 1, label: `${doctors.ananya.fullName} (Front Door)`, pin: ananyaPin, meters: layout.stop1Doctor.meters },
        { sequence: 2, label: `${doctors.vikram.fullName} (Front Door)`, pin: vikramPin, meters: layout.stop2Doctor.meters },
        {
          sequence: 2,
          label: `${chemists.lakshmi.name} (linked PRIMARY chemist)`,
          pin: lakshmiPin,
          meters: layout.stop2Chemist.meters,
        },
        { sequence: 3, label: `${doctors.meera.fullName} (Front Door)`, pin: meeraPin, meters: layout.stop3Doctor.meters },
        {
          sequence: 4,
          label: `${doctors.gateOwner.clinicName} Main Gate: ${doctors.gateOwner.fullName} + ${doctors.arjun.fullName}`,
          pin: gatePin,
          meters: layout.stop4Gate.meters,
        },
        { sequence: 5, label: `${doctors.karthik.fullName} (Front Door)`, pin: karthikPin, meters: layout.stop5Doctor.meters },
      ],
      extras: [
        { label: `${doctors.sunita.fullName} (Ad-Hoc doctor, not on route)`, pin: sunitaPin, meters: layout.extraDoctor.meters },
        { label: `${chemists.ganesh.name} (Ad-Hoc chemist, not on route)`, pin: ganeshPin, meters: layout.extraChemist.meters },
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

const SeedLocationSchema = z.enum(SEED_LOCATIONS);

function readPair(latRaw: string | undefined, lngRaw: string | undefined, bothMessage: string): Point | undefined {
  const lat = latRaw?.trim() ?? "";
  const lng = lngRaw?.trim() ?? "";
  if (lat.length === 0 && lng.length === 0) return undefined;
  if (lat.length === 0 || lng.length === 0) throw new Error(bothMessage);
  const parsed = z.object({ lat: z.coerce.number().pipe(latitudeSchema), lng: z.coerce.number().pipe(longitudeSchema) }).parse({ lat, lng });
  return { latitude: parsed.lat, longitude: parsed.lng };
}

function readSeedLocation(env: NodeJS.ProcessEnv): SeedLocationName {
  const raw = env.SEED_LOCATION?.trim() ?? "";
  if (raw.length === 0) return "adakamaranahalli";
  const parsed = SeedLocationSchema.safeParse(raw.toLowerCase());
  if (!parsed.success) throw new Error('SEED_LOCATION must be "adakamaranahalli" or "gandhibazaar".');
  return parsed.data;
}

/**
 * Anchor for this run. `SEED_LOCATION` picks the spacing and the street addresses (default home ring).
 * `SEED_LAT` / `SEED_LNG` (or legacy `SEED_ANCHOR_LAT` / `SEED_ANCHOR_LNG`) override that preset's origin.
 * `--lat` / `--lng` win over env.
 */
export function resolveTodayRouteSeed(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): TodayRouteSeed {
  const location = readSeedLocation(env);
  const presetOrigin = location === "gandhibazaar" ? GANDHI_BAZAAR_ORIGIN : ADAKAMARANAHALLI_ORIGIN;
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    options: { lat: { type: "string" }, lng: { type: "string" } },
  });
  const flags = CliSchema.parse(values);
  if ((flags.lat === undefined) !== (flags.lng === undefined)) throw new Error("Pass both --lat and --lng, or neither.");
  const cli = flags.lat !== undefined && flags.lng !== undefined ? { latitude: flags.lat, longitude: flags.lng } : undefined;
  const fromSeedLatLng = readPair(env.SEED_LAT, env.SEED_LNG, "Set both SEED_LAT and SEED_LNG, or neither.");
  const fromLegacyAnchor = readPair(
    env.SEED_ANCHOR_LAT,
    env.SEED_ANCHOR_LNG,
    "Set both SEED_ANCHOR_LAT and SEED_ANCHOR_LNG, or neither.",
  );
  return { location, origin: cli ?? fromSeedLatLng ?? fromLegacyAnchor ?? { ...presetOrigin } };
}

function printSummary(result: TodayRouteResult): void {
  // process.stdout, like db:seed-dev: a terminal report for the developer, not an application log.
  const fmt = (p: Point) => `${p.latitude.toFixed(7)}, ${p.longitude.toFixed(7)}`;
  const lines = [
    "",
    `Today's route ${result.planId} for ${result.planDate} IST: PUBLISHED, WORKDAY, Joint Visit Day.`,
    result.replacedStops > 0 ? `Replaced ${result.replacedStops} existing stop(s) and cleared Start / End Route.` : "Created fresh.",
    `Anchor: ${result.location} ${fmt(result.origin)}`,
    "",
  ];
  for (const stop of result.stops) {
    lines.push(`  Stop ${stop.sequence}  ${String(stop.meters).padStart(3)} m  ${fmt(stop.pin)}  ${stop.label}`);
  }
  lines.push("");
  for (const extra of result.extras) {
    lines.push(`  Extra   ${String(extra.meters).padStart(3)} m  ${fmt(extra.pin)}  ${extra.label}`);
  }
  lines.push(
    "",
    "Visit forms: Dr. Ananya Sharma is Visit 1 of 9 and a dispensing doctor.",
    "Dr. Meera Nair is Visit 4 of 9. Dr. Karthik Shetty is Visit 8 of 9 with no WhatsApp number.",
    "6 active products. Dravya-ImmunoKids Launch is open from 7 days ago through 30 days ahead.",
    "On the phone: pull to refresh Home (forces the morning prefetch), then open the Live Route.",
    "",
  );
  process.stdout.write(lines.join("\n"));
}

async function main(): Promise<void> {
  assertNotProduction();
  const seed = resolveTodayRouteSeed(process.argv.slice(2).filter((arg) => arg !== "--"));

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
    printSummary(await seedTodayRoute(client, seed));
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
