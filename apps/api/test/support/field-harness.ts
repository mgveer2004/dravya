import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { routeWeekStart, type Role } from "@dravya/shared";
import { createApp } from "../../src/app.ts";
import { createJwtService, type JwtService } from "../../src/auth/jwt.ts";
import { hashPassword } from "../../src/auth/password.ts";
import { createSessions, type Sessions } from "../../src/db/session.ts";
import type { ExportGate } from "../../src/exports/csv-stream.ts";
import type { DbClient } from "../../src/db/types.ts";
import { logger } from "../../src/logger.ts";
import { createLiveHub, type LiveHub } from "../../src/realtime/live-hub.ts";
import { createPushService, type PushMessage, type PushSender, type PushService } from "../../src/services/push.ts";
import { attachWebSocketServer, type RealtimeServer } from "../../src/ws.ts";
import { createTestDatabase, type TestDatabase } from "./pglite.ts";

/* Parsed HTTP bodies are asserted field by field; typing every response shape would only add noise. */
/* eslint-disable @typescript-eslint/no-explicit-any */
export type Res = { status: number; body: any };
export type Json = Record<string, any>;
/* eslint-enable @typescript-eslint/no-explicit-any */
export type PgErr = Error & { code?: string; constraint?: string };

export const WEB_ORIGIN = "http://localhost:3000";

/** The default doctor / chemist pin, and the shared MAIN_GATE pin of the joint-visit scenario. */
export const PIN = { lat: 12.9716, lon: 77.5946 };
export const MG_PIN = { lat: 12.9, lon: 77.6 };

const METERS_PER_DEGREE = (Math.PI / 180) * 6_371_008.8;
/** A latitude `meters` due north of `lat` (the Haversine distance between the two is `meters`). */
export const northOf = (lat: number, meters: number) => lat + meters / METERS_PER_DEGREE;
/** A device timestamp relative to the server clock. */
export const iso = (offsetSeconds = 0) => new Date(Date.now() + offsetSeconds * 1000).toISOString();
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Every MR1 doctor / chemist that is a planned target of MR1's route today (one stop each, except the linked pair). */
const MR1_DOCTORS = [
  "Gon20", "Gon50", "Gwm45", "Gwmns", "Gdnm45", "Gdnmns", "Gfar",
  "Qz0", "Qz2", "Qz3", "Qz4", "Qz5",
  "Dzero", "Dzero2", "Dlinked", "Sok", "Sdiv", "Sbad", "Yel1", "Lws1", "Eod1", "Eod2",
] as const;
const MR1_CHEMISTS = ["Chon", "Chdnm"] as const;

export type Harness = {
  database: TestDatabase;
  sessions: Sessions;
  jwt: JwtService;
  hub: LiveHub;
  /** Post-commit push dispatcher; `pushes` records every message handed to the (fake) Expo sender. */
  push: PushService;
  pushes: PushMessage[];
  server: Server;
  port: number;
  realtime: RealtimeServer | undefined;
  users: Record<string, { id: string; role: Role }>;
  ids: Record<string, string>;
  ent: Record<string, string>;
  route: Record<string, string>;
  today: string;
  owner: <T>(text: string, params?: unknown[]) => Promise<T[]>;
  uid: (who: string) => string;
  tokenOf: (who: string) => string;
  call: (who: string | null, method: string, path: string, body?: unknown) => Promise<Res>;
  ok: (res: Res, status?: number) => Json;
  fails: (res: Res, status: number, code: string) => Json;
  as: <T>(who: string, fn: (client: DbClient) => Promise<T>) => Promise<T>;
  dbRejects: (promise: Promise<unknown>, code: string, match: string | RegExp) => Promise<void>;
  setStatus: (who: string, status: "ACTIVE" | "SUSPENDED") => Promise<unknown>;
  /** The route_stop_targets id of an entity on a route. */
  targetOf: (routeKey: string, entityKey: string) => Promise<string>;
  /** POST /api/sync/batch as `who`; returns the per-item results in request order. */
  sync: (who: string, items: Json[]) => Promise<Json[]>;
  close: () => Promise<void>;
};

/**
 * One in-memory PGlite database (every migration, forced RLS) behind the real Express app, a seeded manager
 * hierarchy, territories, approved doctors / chemists, the Layer-1 question bank, two products and today's routes:
 *
 *   MR1  PUBLISHED workday with ~25 planned targets (BLR Area 1)     MR2  PUBLISHED workday, never started
 *   MR3  PUBLISHED Joint Visit Day with ASM2 (MYS Area 1)            MR4  PUBLISHED workday with no stops
 *
 * Hierarchy: CEO > SM > RBM1 > ASM1 > MR1, MR2, MR4; RBM1 > ASM2 > MR3; RBM2 (no team). Nothing here can reach Supabase.
 */
export async function createFieldHarness(
  options: {
    websocket?: boolean;
    exportLimit?: { limit: number; windowMs: number };
    exportGate?: ExportGate;
    /** Replaces the default recording sender (which never touches the network). */
    pushSender?: PushSender;
  } = {},
): Promise<Harness> {
  const database = await createTestDatabase();
  const sessions = createSessions({ request: database.db, admin: database.db });
  const jwt = createJwtService("t".repeat(64));
  const hub = createLiveHub({ sessions });
  const pushes: PushMessage[] = [];
  const recordingSender: PushSender = async (message) => {
    pushes.push(message);
    return `ticket-${pushes.length}`;
  };
  const push = createPushService({ sessions, logger, send: options.pushSender ?? recordingSender });
  const server = createApp({
    sessions,
    jwt,
    liveHub: hub,
    push,
    email: { mode: "dev_noop", sendWelcomeEmail: async () => ({ sent: false, mode: "dev_noop" }) },
    readiness: { isReady: () => true },
    config: { webOrigin: WEB_ORIGIN, appLoginUrl: `${WEB_ORIGIN}/login` },
    rateLimits: {
      authenticatedPerUser: { limit: 100_000, windowMs: 60_000 },
      syncBatchPerUser: { limit: 100_000, windowMs: 60_000 },
      exportPerUser: options.exportLimit ?? { limit: 100_000, windowMs: 60_000 },
    },
    ...(options.exportGate ? { exportGate: options.exportGate } : {}),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const realtime = options.websocket ? attachWebSocketServer({ server, allowedOrigin: WEB_ORIGIN, jwt, sessions, hub }) : undefined;

  const users: Harness["users"] = {};
  const ids: Record<string, string> = {};
  const ent: Record<string, string> = {};
  const route: Record<string, string> = {};
  let phone = 0;

  const owner = async <T>(text: string, params: unknown[] = []) => (await database.pg.query<T>(text, params)).rows;
  const uid = (who: string) => users[who]!.id;
  const tokenOf = (who: string) => jwt.sign({ userId: users[who]!.id, role: users[who]!.role }).token;

  const call: Harness["call"] = async (who, method, path, body) => {
    const token = who ? tokenOf(who) : undefined;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const ok: Harness["ok"] = (res, status = 200) => {
    assert.equal(res.status, status, JSON.stringify(res.body));
    return res.body as Json;
  };
  const fails: Harness["fails"] = (res, status, code) => {
    assert.equal(res.status, status, JSON.stringify(res.body));
    assert.equal(res.body?.error?.code, code, JSON.stringify(res.body));
    return res.body.error as Json;
  };
  const as: Harness["as"] = (who, fn) => sessions.withSession(users[who]!.id, users[who]!.role, fn);
  /** The statement must fail with this SQLSTATE and message (trigger codes) or constraint name (check / unique). */
  const dbRejects: Harness["dbRejects"] = (promise, code, match) =>
    assert.rejects(promise, (err: unknown) => {
      const e = err as PgErr;
      assert.equal(e.code, code, e.message);
      if (typeof match === "string") assert.equal(e.message, match);
      else assert.match(e.message, match);
      return true;
    });
  const setStatus: Harness["setStatus"] = (who, status) =>
    owner("UPDATE public.users SET status = $2::public.user_status, status_changed_at = now() WHERE id = $1", [uid(who), status]);

  const addUser = async (key: string, role: Role, manager: string | null) => {
    phone += 1;
    const [row] = await owner<{ id: string }>(
      `INSERT INTO public.users (full_name, email, phone, role, manager_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, false) RETURNING id`,
      [key, `${key.toLowerCase()}@dravya.test`, `+91984200${String(phone).padStart(4, "0")}`, role, manager ? users[manager]!.id : null, await hashPassword("FieldApi1234")],
    );
    users[key] = { id: row!.id, role };
  };

  const makeEntity = async (kind: "doctor" | "chemist", key: string, submitter: string, approver: string | null, micro: string, over: Json = {}) => {
    const base = { micro_area_id: ids[micro], latitude: PIN.lat, longitude: PIN.lon, pin_accuracy_meters: 8 };
    const body: Json =
      kind === "doctor"
        ? { ...base, full_name: `Dr. Field ${key}`, clinic_name: `${key} Clinic`, facility_type: "FRONT_DOOR", ...over }
        : { ...base, name: `Pharmacy ${key}`, ...over };
    const created = ok(await call(submitter, "POST", kind === "doctor" ? "/api/doctors" : "/api/chemists", body), 201)[kind] as Json;
    if (approver) ok(await call(approver, "POST", `/api/approvals/${kind}/${created.id}/approve`, {}));
    ent[key] = created.id as string;
    return created.id as string;
  };

  const seedRoute = async (mr: string, planner: string, date: string, over: { joint?: string } = {}) => {
    const [row] = await owner<{ id: string }>(
      `INSERT INTO public.route_plans
         (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at, is_joint_visit_day, joint_visit_asm_user_id)
       VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now(), $5, $6) RETURNING id`,
      [uid(mr), uid(planner), date, routeWeekStart(date), over.joint !== undefined, over.joint ? uid(over.joint) : null],
    );
    return row!.id;
  };
  const seedStop = async (routeId: string, planner: string, sequence: number, targets: Array<{ doctor?: string; chemist?: string; linked?: boolean }>) => {
    const [stop] = await owner<{ id: string }>(
      "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by) VALUES ($1, $2, 'ASM_PLANNED', $3) RETURNING id",
      [routeId, sequence, uid(planner)],
    );
    for (const t of targets) {
      await owner(
        "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, chemist_id, is_linked_chemist) VALUES ($1, $2::public.target_type, $3, $4, $5)",
        [stop!.id, t.doctor ? "DOCTOR" : "CHEMIST", t.doctor ?? null, t.chemist ?? null, t.linked ?? false],
      );
    }
    return stop!.id;
  };

  const targetOf: Harness["targetOf"] = async (routeKey, entityKey) => {
    const rows = await owner<{ id: string }>(
      `SELECT t.id FROM public.route_stop_targets AS t
       JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
       WHERE s.route_plan_id = $1 AND (t.doctor_id = $2 OR t.chemist_id = $2)`,
      [route[routeKey], ent[entityKey]],
    );
    assert.equal(rows.length, 1, `${entityKey} must be exactly one target of ${routeKey}`);
    return rows[0]!.id;
  };

  const sync: Harness["sync"] = async (who, items) => {
    const body = ok(await call(who, "POST", "/api/sync/batch", { items }));
    assert.equal(body.results.length, items.length);
    items.forEach((item, index) => assert.equal(body.results[index].client_uuid, item.client_uuid));
    return body.results as Json[];
  };

  const close = async () => {
    await realtime?.close();
    await push.settle();
    hub.close();
    server.close();
    await database.close();
  };

  try {
    const today = (await owner<{ d: string }>("SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d"))[0]!.d;

    await addUser("CEO", "CEO", null);
    await addUser("SM", "SENIOR_MANAGER", "CEO");
    await addUser("RBM1", "RBM", "SM");
    await addUser("RBM2", "RBM", "SM");
    await addUser("ASM1", "ASM", "RBM1");
    await addUser("ASM2", "ASM", "RBM1");
    await addUser("MR1", "MR", "ASM1");
    await addUser("MR2", "MR", "ASM1");
    await addUser("MR3", "MR", "ASM2");
    await addUser("MR4", "MR", "ASM1");

    const [ka] = await owner<{ id: string }>("INSERT INTO public.states (code, name, senior_manager_user_id) VALUES ('KA', 'Karnataka', $1) RETURNING id", [uid("SM")]);
    for (const [code, name, asm] of [["BLR", "Bengaluru", "ASM1"], ["MYS", "Mysore", "ASM2"]] as const) {
      const [city] = await owner<{ id: string }>("INSERT INTO public.cities (state_id, code, name) VALUES ($1, $2, $3) RETURNING id", [ka!.id, code, name]);
      await owner("INSERT INTO public.region_rbm_assignments (city_id, rbm_id, assigned_by) VALUES ($1, $2, $3)", [city!.id, uid("RBM1"), uid("SM")]);
      const [zone] = await owner<{ id: string }>("INSERT INTO public.zones (city_id, name, asm_id) VALUES ($1, 'ZONE 1', $2) RETURNING id", [city!.id, uid(asm)]);
      const areas: ReadonlyArray<readonly [string, string]> = code === "BLR" ? [["A1", "JAY"], ["A2", "KOR"]] : [["A1", "KUV"]];
      for (const [key, areaCode] of areas) {
        const [area] = await owner<{ id: string }>(
          `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, created_by)
           VALUES ($1, $2, $3, $4, $5, 1, $6) RETURNING id`,
          [city!.id, zone!.id, `${name} ${areaCode}`, `${code}-${areaCode}-01`, areaCode, uid("RBM1")],
        );
        ids[`${code}_${key}`] = area!.id;
        const [micro] = await owner<{ id: string }>("INSERT INTO public.micro_areas (area_id, name, created_by) VALUES ($1, 'Block 1', $2) RETURNING id", [area!.id, uid("RBM1")]);
        ids[`${code}_${key}_M1`] = micro!.id;
      }
    }
    for (const [mr, asm, area] of [["MR1", "ASM1", "BLR_A1"], ["MR2", "ASM1", "BLR_A2"], ["MR3", "ASM2", "MYS_A1"]] as const) {
      await as(asm, (c) => c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [ids[area], uid(mr), uid(asm)]));
    }

    // MR1's planned targets.
    for (const key of MR1_DOCTORS) await makeEntity("doctor", key, "MR1", "ASM1", "BLR_A1_M1");
    for (const key of MR1_CHEMISTS) await makeEntity("chemist", key, "MR1", "ASM1", "BLR_A1_M1");
    await makeEntity("chemist", "Clnk", "MR1", "ASM1", "BLR_A1_M1", { linked_doctor_id: ent.Dlinked });
    // Not on the route: ad-hoc candidates, and a PENDING_APPROVAL doctor that must always be refused.
    for (const key of ["Adok", "Adlate"]) await makeEntity("doctor", key, "MR1", "ASM1", "BLR_A1_M1");
    await makeEntity("chemist", "Adrej", "MR1", "ASM1", "BLR_A1_M1");
    await makeEntity("doctor", "Dpend", "MR1", null, "BLR_A1_M1");
    // Another MR's Area (out of MR1's territory).
    await makeEntity("doctor", "Do2", "MR2", "ASM1", "BLR_A2_M1");
    // MR3's Joint Visit Day: a lone doctor pin, a three-doctor MAIN_GATE building sharing one pin, an independent chemist.
    for (const key of ["Dj1", "Dj2"]) await makeEntity("doctor", key, "MR3", "ASM2", "MYS_A1_M1");
    for (const key of ["Mg1", "Mg2", "Mg3"]) {
      await makeEntity("doctor", key, "MR3", "ASM2", "MYS_A1_M1", { facility_type: "MAIN_GATE", latitude: MG_PIN.lat, longitude: MG_PIN.lon });
    }
    // Mg1 owns the pin (the card anchor); Mg2 / Mg3 share it.
    await owner("UPDATE public.doctors SET shared_pin_doctor_id = $1 WHERE id IN ($2, $3)", [ent.Mg1, ent.Mg2, ent.Mg3]);
    for (const key of ["Cj1", "Cj2"]) await makeEntity("chemist", key, "MR3", "ASM2", "MYS_A1_M1");

    // Layer-1 question bank: 5 questions for every visit 1..9 of both target types.
    await owner(
      `INSERT INTO public.question_bank (target_type, layer, visit_number, question_key, question_text, question_type, options, sort_order)
       SELECT t.target_type::public.target_type, 1, v, format('%s_V%s_Q%s', left(t.target_type, 1), v, n),
              format('%s visit %s question %s', t.target_type, v, n), 'RADIO'::public.question_type, '["Yes","No"]'::jsonb, n
       FROM (VALUES ('DOCTOR'), ('CHEMIST')) AS t(target_type), generate_series(1, 9) AS v, generate_series(1, 5) AS n`,
    );
    for (const [key, name, packaging] of [["P1", "Paracetamol 650", "Strip of 15"], ["P2", "Cough Syrup", "Bottle 100 ml"]] as const) {
      const [product] = await owner<{ id: string }>("INSERT INTO public.products (name, packaging) VALUES ($1, $2) RETURNING id", [name, packaging]);
      ids[key] = product!.id;
    }

    // Today's routes (an ASM can never create them, so they are seeded as the table owner).
    route.MR1_TODAY = await seedRoute("MR1", "ASM1", today);
    let sequence = 0;
    for (const key of MR1_DOCTORS) {
      sequence += 1;
      await seedStop(route.MR1_TODAY, "ASM1", sequence, key === "Dlinked" ? [{ doctor: ent.Dlinked }, { chemist: ent.Clnk, linked: true }] : [{ doctor: ent[key] }]);
    }
    for (const key of MR1_CHEMISTS) {
      sequence += 1;
      await seedStop(route.MR1_TODAY, "ASM1", sequence, [{ chemist: ent[key] }]);
    }

    route.MR2_TODAY = await seedRoute("MR2", "ASM1", today);
    await seedStop(route.MR2_TODAY, "ASM1", 1, [{ doctor: ent.Do2 }]);

    route.MR3_TODAY = await seedRoute("MR3", "ASM2", today, { joint: "ASM2" });
    await seedStop(route.MR3_TODAY, "ASM2", 1, [{ doctor: ent.Dj1 }]);
    await seedStop(route.MR3_TODAY, "ASM2", 2, [{ doctor: ent.Mg1 }, { doctor: ent.Mg2 }, { doctor: ent.Mg3 }]);
    await seedStop(route.MR3_TODAY, "ASM2", 3, [{ chemist: ent.Cj1 }]);
    await seedStop(route.MR3_TODAY, "ASM2", 4, [{ chemist: ent.Cj2 }]);
    await seedStop(route.MR3_TODAY, "ASM2", 5, [{ doctor: ent.Dj2 }]);

    route.MR4_TODAY = await seedRoute("MR4", "ASM1", today);

    return {
      database, sessions, jwt, hub, push, pushes, server, port, realtime, users, ids, ent, route, today,
      owner, uid, tokenOf, call, ok, fails, as, dbRejects, setStatus, targetOf, sync, close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/* Sync item builders                                                         */
/* -------------------------------------------------------------------------- */

type Fix = { lat: number; lon: number };

export const sniperFix = (pin: Fix, metersNorth: number, accuracy: number, claimedDistance = metersNorth): Json => ({
  latitude: northOf(pin.lat, metersNorth),
  longitude: pin.lon,
  accuracy_meters: accuracy,
  distance_meters: claimedDistance,
});

export const watermarkFix = (pin: Fix, accuracy = 12): Json => ({
  latitude: pin.lat,
  longitude: pin.lon,
  accuracy_meters: accuracy,
  captured_at: iso(-90),
});

/** Section A answers for a visit: the first `unanswered` of the 5 questions are "Did not get answer". */
export const answersFor = (kind: "D" | "C", visitNumber: number, unanswered: number): Json[] =>
  [1, 2, 3, 4, 5].map((n) => {
    const base = { question_key: `${kind}_V${visitNumber}_Q${n}`, answered_at: iso(-100) };
    return n <= unanswered ? { ...base, is_did_not_get_answer: true } : { ...base, selected_value: ["Yes"] };
  });

export const visitItem = (targetId: string, payload: Json = {}, over: Json = {}): Json => ({
  client_uuid: randomUUID(),
  event_type: "VISIT_SUBMISSION",
  occurred_at: iso(-60),
  payload: {
    route_stop_target_id: targetId,
    status: "ON_SITE",
    met: true,
    sniper_fix: sniperFix(PIN, 0, 10),
    ...payload,
  },
  ...over,
});

export const closingItem = (eventType: "MR_DIVERTED" | "LEFT_WITHOUT_SUBMIT" | "YELLOW_ALERT" | "EOD_AUTO_DIVERT", targetId: string, payload: Json = {}): Json => ({
  client_uuid: randomUUID(),
  event_type: eventType,
  occurred_at: iso(-60),
  payload: { route_stop_target_id: targetId, ...(eventType === "MR_DIVERTED" ? { divert_reason: "Doctor on leave" } : {}), ...payload },
});

export const pingItem = (offsetSeconds: number, over: Json = {}, kind: "LOCATION_PING" | "LOCATION_HEARTBEAT" = "LOCATION_PING"): Json => ({
  client_uuid: randomUUID(),
  event_type: kind,
  occurred_at: iso(offsetSeconds),
  payload: { latitude: PIN.lat, longitude: PIN.lon, accuracy_meters: 8, platform: "ANDROID", ...over },
});
