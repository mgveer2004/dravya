import "./support/quiet.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { isoWeekday, routeWeekStart, type Role } from "@dravya/shared";
import { createApp } from "../src/app.ts";
import { createJwtService } from "../src/auth/jwt.ts";
import { hashPassword } from "../src/auth/password.ts";
import { createSessions, type Sessions } from "../src/db/session.ts";
import type { DbClient } from "../src/db/types.ts";
import { createTestDatabase, type TestDatabase } from "./support/pglite.ts";

/* Parsed HTTP bodies are asserted field by field; typing every response shape would only add noise. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Res = { status: number; body: any };
type Json = Record<string, any>;
/* eslint-enable @typescript-eslint/no-explicit-any */
type PgErr = Error & { code?: string; constraint?: string };

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * Step 3C: ASM weekly route planning (drizzle/0010 triggers + routes.ts), Start Navigation question freezing and the
 * private My Planner diary, over real Express HTTP against an in-memory PGlite database. Nothing here can reach
 * Supabase. One scenario runs top to bottom, so each test builds on the state left by the previous one.
 *
 * "Today" is whatever the database says the IST date is right now: routes for today / yesterday are inserted as the
 * table owner (an ASM can never create them), every other route is planned through the API.
 */
describe("routes API: weekly planner, IST lock, start navigation, My Planner (HTTP + PGlite)", () => {
  let database: TestDatabase;
  let sessions: Sessions;
  let server: Server;
  let port: number;
  const jwt = createJwtService("t".repeat(64));
  const users: Record<string, { id: string; role: Role }> = {};
  const ids: Record<string, string> = {};
  const ent: Record<string, string> = {};
  const route: Record<string, string> = {};
  let phone = 0;

  let today = "";
  let yesterday = "";
  let tomorrow = "";
  let W1 = ""; // the first Monday strictly after today (IST)
  let W2 = "";
  let W3 = "";
  const owner = async <T>(text: string, params: unknown[] = []) => (await database.pg.query<T>(text, params)).rows;
  const uid = (who: string) => users[who]!.id;

  const call = async (who: string | null, method: string, path: string, body?: unknown): Promise<Res> => {
    const token = who ? jwt.sign({ userId: users[who]!.id, role: users[who]!.role }).token : undefined;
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
  const ok = (res: Res, status = 200) => {
    assert.equal(res.status, status, JSON.stringify(res.body));
    return res.body as Json;
  };
  const fails = (res: Res, status: number, code: string) => {
    assert.equal(res.status, status, JSON.stringify(res.body));
    assert.equal(res.body?.error?.code, code, JSON.stringify(res.body));
    return res.body.error as Json;
  };
  const as = <T>(who: string, fn: (client: DbClient) => Promise<T>) => sessions.withSession(users[who]!.id, users[who]!.role, fn);
  /** The statement must fail with this SQLSTATE and message (trigger codes) or constraint name (check / unique). */
  const dbRejects = (promise: Promise<unknown>, code: string, match: string | RegExp) =>
    assert.rejects(promise, (err: unknown) => {
      const e = err as PgErr;
      assert.equal(e.code, code, e.message);
      if (typeof match === "string") assert.equal(e.message, match);
      else assert.match(e.message, match);
      return true;
    });

  const addUser = async (key: string, role: Role, manager: string | null) => {
    phone += 1;
    const [row] = await owner<{ id: string }>(
      `INSERT INTO public.users (full_name, email, phone, role, manager_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, false) RETURNING id`,
      [key, `${key.toLowerCase()}@dravya.test`, `+91984100${String(phone).padStart(4, "0")}`, role, manager ? users[manager]!.id : null, await hashPassword("RoutesApi123")],
    );
    users[key] = { id: row!.id, role };
  };
  const setStatus = (who: string, status: "ACTIVE" | "SUSPENDED") =>
    owner("UPDATE public.users SET status = $2::public.user_status, status_changed_at = now() WHERE id = $1", [uid(who), status]);

  /* ---- request-body builders ------------------------------------------------------------------------------- */
  const doc = (id: string) => ({ target_type: "DOCTOR", doctor_id: id });
  const chem = (id: string, linked = false) => ({ target_type: "CHEMIST", chemist_id: id, is_linked_chemist: linked });
  const stopOf = (...targets: Json[]) => ({ targets });
  const plan = (mr: string, date: string, over: Json = {}): Json => ({ mr_user_id: uid(mr), plan_date: date, ...over });

  const doctorBody = (micro: string, over: Json = {}): Json => ({
    micro_area_id: ids[micro], full_name: "Dr. Placeholder", facility_type: "FRONT_DOOR",
    latitude: 12.9716, longitude: 77.5946, pin_accuracy_meters: 8, ...over,
  });
  const chemistBody = (micro: string, over: Json = {}): Json => ({
    micro_area_id: ids[micro], name: "Placeholder Pharmacy", latitude: 12.9716, longitude: 77.5946, pin_accuracy_meters: 8, ...over,
  });
  /** Submits through the API and (optionally) approves; returns the new id. */
  const makeEntity = async (kind: "doctor" | "chemist", key: string, submitter: string, approver: string | null, micro: string, over: Json = {}) => {
    const body = kind === "doctor" ? doctorBody(micro, { full_name: `Dr. Route ${key}`, clinic_name: `${key} Clinic`, ...over }) : chemistBody(micro, { name: `Pharmacy ${key}`, ...over });
    const created = ok(await call(submitter, "POST", kind === "doctor" ? "/api/doctors" : "/api/chemists", body), 201)[kind] as Json;
    if (approver) ok(await call(approver, "POST", `/api/approvals/${kind}/${created.id}/approve`, {}));
    ent[key] = created.id as string;
    return created.id as string;
  };

  /** Owner-side route builder for today / yesterday: an ASM can never plan those, so they are seeded directly. */
  const seedRoute = async (mr: string, date: string, dayType: string, status: "DRAFT" | "PUBLISHED") => {
    const [row] = await owner<{ id: string }>(
      `INSERT INTO public.route_plans (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at)
       VALUES ($1, $2, $3::date, $4::date, $5::public.route_day_type, $6::public.route_plan_status, CASE WHEN $6 = 'PUBLISHED' THEN now() END)
       RETURNING id`,
      [uid(mr), uid("ASM1"), date, routeWeekStart(date), dayType, status],
    );
    return row!.id;
  };
  const seedStop = async (routeId: string, sequence: number, targets: Array<{ doctor?: string; chemist?: string; linked?: boolean }>) => {
    const [stop] = await owner<{ id: string }>(
      "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by) VALUES ($1, $2, 'ASM_PLANNED', $3) RETURNING id",
      [routeId, sequence, uid("ASM1")],
    );
    for (const t of targets) {
      await owner(
        "INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, chemist_id, is_linked_chemist) VALUES ($1, $2::public.target_type, $3, $4, $5)",
        [stop!.id, t.doctor ? "DOCTOR" : "CHEMIST", t.doctor ?? null, t.chemist ?? null, t.linked ?? false],
      );
    }
    return stop!.id;
  };
  const stopCount = async (routeId: string) => Number((await owner<{ n: string }>("SELECT count(*) AS n FROM public.route_plan_stops WHERE route_plan_id = $1", [routeId]))[0]!.n);
  const targetCount = async (routeId: string) =>
    Number((await owner<{ n: string }>(
      "SELECT count(*) AS n FROM public.route_stop_targets t JOIN public.route_plan_stops s ON s.id = t.route_plan_stop_id WHERE s.route_plan_id = $1", [routeId],
    ))[0]!.n);

  before(async () => {
    database = await createTestDatabase();
    sessions = createSessions({ request: database.db, admin: database.db });
    server = createApp({
      sessions,
      jwt,
      email: { mode: "dev_noop", sendWelcomeEmail: async () => ({ sent: false, mode: "dev_noop" }) },
      readiness: { isReady: () => true },
      config: { webOrigin: "http://localhost:3000", appLoginUrl: "http://localhost:3000/login" },
      rateLimits: { authenticatedPerUser: { limit: 10_000, windowMs: 60_000 } },
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;

    today = (await owner<{ d: string }>("SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d"))[0]!.d;
    yesterday = addDays(today, -1);
    tomorrow = addDays(today, 1);
    W1 = addDays(today, 8 - isoWeekday(today));
    W2 = addDays(W1, 7);
    W3 = addDays(W1, 14);
    await addUser("CEO", "CEO", null);
    await addUser("SM", "SENIOR_MANAGER", "CEO");
    await addUser("RBM1", "RBM", "SM");
    await addUser("RBM2", "RBM", "SM");
    await addUser("ASM1", "ASM", "RBM1");
    await addUser("ASM2", "ASM", "RBM1");
    await addUser("MR1", "MR", "ASM1");
    await addUser("MR2", "MR", "ASM1");
    await addUser("MR3", "MR", "ASM2");
    await addUser("MR4", "MR", "ASM1"); // no Area: only ever gets target-free days
    await addUser("MR_OFF", "MR", "ASM1");
    await setStatus("MR_OFF", "SUSPENDED");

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
        for (const n of key === "A1" && code === "BLR" ? [1, 2] : [1]) {
          const [micro] = await owner<{ id: string }>("INSERT INTO public.micro_areas (area_id, name, created_by) VALUES ($1, $2, $3) RETURNING id", [area!.id, `Block ${n}`, uid("RBM1")]);
          ids[`${code}_${key}_M${n}`] = micro!.id;
        }
      }
    }
    for (const [mr, asm, area] of [["MR1", "ASM1", "BLR_A1"], ["MR2", "ASM1", "BLR_A2"], ["MR3", "ASM2", "MYS_A1"]] as const) {
      await as(asm, (c) => c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [ids[area], uid(mr), uid(asm)]));
    }

    // Planner targets (all ACTIVE unless noted), created through the real approval flow.
    await makeEntity("doctor", "DA", "MR1", "ASM1", "BLR_A1_M1");
    await makeEntity("doctor", "DB", "MR1", "ASM1", "BLR_A1_M2");
    await makeEntity("chemist", "CA", "MR1", "ASM1", "BLR_A1_M1", { linked_doctor_id: ent.DA });
    await makeEntity("chemist", "CB", "MR1", "ASM1", "BLR_A1_M2");
    // Three MAIN_GATE doctors in one building share one GPS pin.
    for (const key of ["MG1", "MG2", "MG3"]) await makeEntity("doctor", key, "MR1", "ASM1", "BLR_A1_M1", { facility_type: "MAIN_GATE", latitude: 12.9, longitude: 77.6 });
    // Start-navigation targets with known visit counts.
    for (const key of ["D0", "D2", "D12"]) await makeEntity("doctor", key, "MR1", "ASM1", "BLR_A1_M1");
    for (const key of ["C0", "C3"]) await makeEntity("chemist", key, "MR1", "ASM1", "BLR_A1_M1");
    await owner("UPDATE public.doctors SET total_visit_count = CASE id WHEN $1 THEN 2 ELSE 12 END WHERE id IN ($1, $2)", [ent.D2, ent.D12]);
    await owner("UPDATE public.chemists SET total_visit_count = 3 WHERE id = $1", [ent.C3]);
    // Targets that must be refused.
    await makeEntity("doctor", "DP", "MR1", null, "BLR_A1_M1"); // PENDING_APPROVAL
    await makeEntity("chemist", "CP", "MR1", null, "BLR_A1_M1");
    const rejected = await makeEntity("doctor", "DR", "MR1", null, "BLR_A1_M1");
    ok(await call("ASM1", "POST", `/api/approvals/doctor/${rejected}/reject`, { reason: "Clinic does not exist" }));
    const inactiveDoctor = await makeEntity("doctor", "DI", "MR1", "ASM1", "BLR_A1_M1");
    ok(await call("ASM1", "PATCH", `/api/doctors/${inactiveDoctor}/status`, { status: "INACTIVE", reason: "Retired from practice" }));
    const inactiveChemist = await makeEntity("chemist", "CI", "MR1", "ASM1", "BLR_A1_M1");
    ok(await call("ASM1", "PATCH", `/api/chemists/${inactiveChemist}/status`, { status: "INACTIVE", reason: "Shop closed" }));
    // Other MRs' Areas.
    await makeEntity("doctor", "DO2", "MR2", "ASM1", "BLR_A2_M1");
    await makeEntity("chemist", "CO2", "MR2", "ASM1", "BLR_A2_M1");
    await makeEntity("doctor", "DO3", "MR3", "ASM2", "MYS_A1_M1");

    // Layer-1 question bank: 5 questions for every visit 1..9 of both target types, plus decoys that must never be frozen.
    await owner(
      `INSERT INTO public.question_bank (target_type, layer, visit_number, question_key, question_text, question_type, options, sort_order)
       SELECT t.target_type::public.target_type, 1, v, format('%s_V%s_Q%s', left(t.target_type, 1), v, n),
              format('%s visit %s question %s', t.target_type, v, n), 'RADIO'::public.question_type, '["Yes","No"]'::jsonb, n
       FROM (VALUES ('DOCTOR'), ('CHEMIST')) AS t(target_type), generate_series(1, 9) AS v, generate_series(1, 5) AS n`,
    );
    await owner(
      `INSERT INTO public.question_bank (target_type, layer, visit_number, question_key, question_text, question_type, sort_order, is_active)
       VALUES ('DOCTOR', 2, 3, 'D_LAYER2_V3', 'Layer 2 decoy', 'TEXT', 6, true),
              ('DOCTOR', 1, 3, 'D_OFF_V3', 'Inactive decoy', 'TEXT', 7, false)`,
    );

    // Routes the ASM can never create: yesterday, and today.
    route.MR1_YESTERDAY = await seedRoute("MR1", yesterday, "LEAVE", "PUBLISHED");
    route.MR3_TODAY_LEAVE = await seedRoute("MR3", today, "LEAVE", "PUBLISHED");
    route.MR2_TODAY_DRAFT = await seedRoute("MR2", today, "WORKDAY", "DRAFT");
    ids.MR2_TODAY_STOP = await seedStop(route.MR2_TODAY_DRAFT, 1, [{ doctor: ent.DO2 }]);
    route.MR1_TODAY = await seedRoute("MR1", today, "WORKDAY", "PUBLISHED");
    await seedStop(route.MR1_TODAY, 1, [{ doctor: ent.D0 }, { chemist: ent.C0, linked: true }]);
    await seedStop(route.MR1_TODAY, 2, [{ doctor: ent.D2 }]);
    await seedStop(route.MR1_TODAY, 3, [{ doctor: ent.D12 }]);
    await seedStop(route.MR1_TODAY, 4, [{ chemist: ent.C3 }]);
  });

  after(async () => {
    server?.close();
    await database?.close();
  });

  /* ======================================================================================================== */
  it("1. is default-deny: 401 without a token, role allow-lists, strict bodies, and a suspended user is cut off at once", async () => {
    const someId = crypto.randomUUID();
    for (const [method, path] of [
      ["POST", "/api/routes"], ["GET", "/api/routes"], ["GET", `/api/routes/${someId}`], ["PATCH", `/api/routes/${someId}`],
      ["DELETE", `/api/routes/${someId}`], ["POST", `/api/routes/${someId}/start`], ["GET", "/api/my-planner"], ["POST", "/api/my-planner"],
    ] as const) {
      fails(await call(null, method, path, method === "GET" || method === "DELETE" ? undefined : {}), 401, "UNAUTHORIZED");
    }

    // Role allow-lists (default deny): only ASMs write plans, only MRs start them.
    fails(await call("MR1", "POST", "/api/routes", plan("MR1", W3)), 403, "FORBIDDEN");
    fails(await call("MR1", "PATCH", `/api/routes/${someId}`, { publish: false }), 403, "FORBIDDEN");
    fails(await call("MR1", "DELETE", `/api/routes/${someId}`), 403, "FORBIDDEN");
    fails(await call("ASM1", "POST", `/api/routes/${someId}/start`, {}), 403, "FORBIDDEN");
    fails(await call("CEO", "POST", `/api/routes/${someId}/start`, {}), 403, "FORBIDDEN");

    // Strict unknown-key rejection (mass assignment): nothing protected can be injected.
    const valid = plan("MR1", addDays(W3, 1), { day_type: "LEAVE" });
    const injections: Json[] = [
      { planned_by: uid("CEO") }, { status: "PUBLISHED" }, { joint_visit_asm_user_id: uid("ASM1") }, { route_started_at: new Date().toISOString() },
      { navigation_started_at: new Date().toISOString() }, { week_start_date: W3 }, { id: crypto.randomUUID() }, { published_at: new Date().toISOString() },
    ];
    for (const extra of injections) {
      const error = fails(await call("ASM1", "POST", "/api/routes", { ...valid, ...extra }), 400, "VALIDATION_ERROR");
      assert.ok(error.details.length > 0, `unknown key ${Object.keys(extra)[0]} is rejected, never ignored`);
    }
    fails(await call("ASM1", "POST", "/api/routes", { ...plan("MR1", addDays(W3, 2)), stops: [{ sequence: 1, targets: [doc(ent.DA!)] }] }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "POST", "/api/routes", { ...plan("MR1", addDays(W3, 2)), stops: [stopOf({ ...doc(ent.DA!), status: "COMPLETED" })] }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "POST", "/api/routes", { ...plan("MR1", addDays(W3, 2)), stops: [stopOf({ target_type: "DOCTOR", chemist_id: ent.CA })] }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "POST", "/api/routes", { ...plan("MR1", addDays(W3, 2)), stops: [stopOf(doc(ent.DA!)), stopOf(doc(ent.DA!))] }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "POST", "/api/routes", { ...plan("MR1", addDays(W3, 2)), stops: [stopOf(doc(ent.DA!), doc(ent.DA!))] }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "POST", "/api/routes", { ...plan("MR1", "2027-02-30") }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "POST", "/api/routes", { plan_date: W3 }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "POST", "/api/routes", { ...plan("MR1", W3), mr_user_id: "not-a-uuid" }), 400, "VALIDATION_ERROR");
    for (const body of [{}, { mr_user_id: uid("MR1") }, { plan_date: W3 }, { status: "DRAFT" }, { plan_date: W3, day_type: "LEAVE", sequence: 2 }]) {
      fails(await call("ASM1", "PATCH", `/api/routes/${someId}`, body), 400, "VALIDATION_ERROR");
    }
    fails(await call("MR1", "POST", `/api/routes/${someId}/start`, { route_started_at: new Date().toISOString() }), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "POST", "/api/routes/not-a-uuid/start", {}), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "GET", "/api/routes?foo=1"), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "GET", "/api/routes?from=2026-13-01"), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "GET", "/api/routes?limit=101"), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "GET", "/api/routes/not-a-uuid"), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "GET", "/api/routes?cursor=not-a-uuid"), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "GET", `/api/routes?from=${W1}&to=${addDays(W1, -1)}`), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "GET", `/api/routes?from=${W1}&to=${addDays(W1, 42)}`), 400, "VALIDATION_ERROR");
    assert.equal((await owner("SELECT 1 FROM public.route_plans WHERE plan_date >= $1::date", [W3])).length, 0, "nothing was written by the rejected requests");

    // A suspended user is cut off on their very next request, whatever their (still valid) token says.
    await setStatus("ASM2", "SUSPENDED");
    await setStatus("MR3", "SUSPENDED");
    fails(await call("ASM2", "POST", "/api/routes", plan("MR3", W3, { day_type: "LEAVE" })), 401, "USER_SUSPENDED");
    fails(await call("ASM2", "GET", "/api/routes"), 401, "USER_SUSPENDED");
    fails(await call("ASM2", "GET", "/api/my-planner"), 401, "USER_SUSPENDED");
    fails(await call("MR3", "GET", "/api/routes"), 401, "USER_SUSPENDED");
    fails(await call("MR3", "POST", `/api/routes/${route.MR3_TODAY_LEAVE}/start`, {}), 401, "USER_SUSPENDED");
    fails(await call("MR3", "POST", "/api/my-planner", { title: "ghost", starts_at: new Date().toISOString(), ends_at: new Date().toISOString() }), 401, "USER_SUSPENDED");
    assert.equal(ok(await call("ASM1", "GET", "/api/routes")).items.length >= 0, true, "other users are unaffected");
    await setStatus("ASM2", "ACTIVE");
    await setStatus("MR3", "ACTIVE");
    ok(await call("MR3", "GET", "/api/routes"));
  });

  /* ======================================================================================================== */
  it("2. ASM weekly planning: PUBLISHED / DRAFT Mon-Sat, Sunday rules, direct-report and target-area checks, shared GPS pins", async () => {
    // --- A PUBLISHED Monday with a doctor + linked chemist, an independent doctor, and an independent chemist.
    const monday = ok(await call("ASM1", "POST", "/api/routes", plan("MR1", W1, { stops: [stopOf(doc(ent.DA!), chem(ent.CA!, true)), stopOf(doc(ent.DB!)), stopOf(chem(ent.CB!))] })), 201).route as Json;
    route.MR1_MON = monday.id;
    assert.deepEqual([monday.status, monday.day_type, monday.plan_date, monday.week_start_date], ["PUBLISHED", "WORKDAY", W1, W1]);
    assert.ok(monday.published_at, "a published plan carries published_at");
    assert.equal(monday.planned_by_user_id, uid("ASM1"));
    assert.equal(monday.mr.id, uid("MR1"));
    assert.equal(monday.is_joint_visit_day, false);
    assert.equal(monday.joint_visit_asm_user_id, null);
    assert.equal(monday.route_started_at, null);
    assert.deepEqual(monday.stops.map((s: Json) => s.sequence), [1, 2, 3], "stop order is the array order, server-assigned");
    assert.ok(monday.stops.every((s: Json) => s.origin === "ASM_PLANNED" && s.status === "PLANNED"));
    assert.deepEqual(monday.stops[0].targets.map((t: Json) => [t.target_type, t.is_linked_chemist]), [["DOCTOR", false], ["CHEMIST", true]], "the doctor comes first, then the linked chemist");
    assert.equal(monday.stops[0].targets[0].doctor_id, ent.DA);
    assert.equal(monday.stops[0].targets[1].chemist_id, ent.CA);
    assert.equal(monday.stops[2].targets[0].target_type, "CHEMIST");
    for (const target of monday.stops.flatMap((s: Json) => s.targets as Json[])) {
      assert.equal(typeof target.latitude, "number");
      assert.equal(typeof target.longitude, "number");
      assert.equal("lat" in target || "lng" in target, false, "coordinates are latitude / longitude everywhere");
      assert.equal(target.questionnaire, null, "nothing is frozen before Start Navigation");
    }
    assert.match(monday.stops[0].targets[0].code, /^DHC/);

    // --- DRAFT days, for MR1 and MR2, including a joint-visit day and every non-working day type.
    const draft = ok(await call("ASM1", "POST", "/api/routes", plan("MR1", addDays(W1, 1), { publish: false })), 201).route as Json;
    route.MR1_TUE_DRAFT = draft.id;
    assert.deepEqual([draft.status, draft.published_at, draft.stops.length], ["DRAFT", null, 0]);

    const joint = ok(await call("ASM1", "POST", "/api/routes", plan("MR2", W1, { is_joint_visit_day: true, stops: [stopOf(doc(ent.DO2!))] })), 201).route as Json;
    route.MR2_MON_JOINT = joint.id;
    assert.deepEqual([joint.is_joint_visit_day, joint.joint_visit_asm_user_id], [true, uid("ASM1")], "the joint-visit ASM is always the calling ASM");

    route.MR2_THU_TRAINING = ok(await call("ASM1", "POST", "/api/routes", plan("MR2", addDays(W1, 3), { day_type: "TRAINING" })), 201).route.id;
    route.MR2_SAT = ok(await call("ASM1", "POST", "/api/routes", plan("MR2", addDays(W1, 5), { stops: [stopOf(chem(ent.CO2!))] })), 201).route.id;
    const holiday = ok(await call("ASM1", "POST", "/api/routes", plan("MR2", addDays(W1, 6), { day_type: "HOLIDAY" })), 201).route as Json;
    route.MR2_SUN_HOLIDAY = holiday.id;
    assert.deepEqual([holiday.day_type, holiday.week_start_date, holiday.stops.length], ["HOLIDAY", W1, 0]);

    // --- Sunday is off by default (no plan) but not blocked: LEAVE works, and an explicit WORKDAY with stops works too.
    const sunLeave = ok(await call("ASM1", "POST", "/api/routes", plan("MR1", addDays(W1, 6), { day_type: "LEAVE" })), 201).route as Json;
    route.MR1_SUN_LEAVE = sunLeave.id;
    assert.equal(sunLeave.day_type, "LEAVE");
    const sundayW2 = addDays(W2, 6);
    assert.equal(isoWeekday(sundayW2), 7);
    const sundayWorkday = ok(await call("ASM1", "POST", "/api/routes", plan("MR2", sundayW2, { stops: [stopOf(doc(ent.DO2!))] })), 201).route as Json;
    assert.deepEqual([sundayWorkday.day_type, sundayWorkday.plan_date, sundayWorkday.status, sundayWorkday.stops.length], ["WORKDAY", sundayW2, "PUBLISHED", 1]);
    assert.equal((await call("ASM1", "DELETE", `/api/routes/${sundayWorkday.id}`)).status, 204);
    const sundayEmptyWorkday = ok(await call("ASM1", "POST", "/api/routes", plan("MR4", sundayW2, { day_type: "WORKDAY" })), 201).route as Json;
    assert.deepEqual([sundayEmptyWorkday.day_type, sundayEmptyWorkday.stops.length], ["WORKDAY", 0]);
    assert.equal((await call("ASM1", "DELETE", `/api/routes/${sundayEmptyWorkday.id}`)).status, 204);
    // HOLIDAY / TRAINING / LEAVE carry no stops and cannot be joint-visit days.
    for (const dayType of ["HOLIDAY", "TRAINING", "LEAVE"]) {
      const withStops = fails(await call("ASM1", "POST", "/api/routes", plan("MR4", addDays(W2, 2), { day_type: dayType, stops: [stopOf(doc(ent.DA!))] })), 400, "VALIDATION_ERROR");
      assert.ok(withStops.details.some((d: Json) => d.path === "stops"));
      const withJoint = fails(await call("ASM1", "POST", "/api/routes", plan("MR4", addDays(W2, 2), { day_type: dayType, is_joint_visit_day: true })), 400, "VALIDATION_ERROR");
      assert.ok(withJoint.details.some((d: Json) => d.path === "is_joint_visit_day"));
    }
    // The same rules also hold in the database itself (the API's pre-checks are not the only line of defence).
    const raw = (sql: string, params: unknown[]) => as("ASM1", (c) => c.query(sql, params));
    const insertPlan = "INSERT INTO public.route_plans (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, is_joint_visit_day, joint_visit_asm_user_id) VALUES ($1, $2, $3::date, $4::date, $5::public.route_day_type, 'DRAFT', $6, $7)";
    const sundayW3 = addDays(W3, 6);
    // No Sunday CHECK exists: the database accepts a Sunday WORKDAY as well.
    await raw(insertPlan, [uid("MR4"), uid("ASM1"), sundayW3, W3, "WORKDAY", false, null]);
    await owner("DELETE FROM public.route_plans WHERE mr_user_id = $1 AND plan_date = $2::date", [uid("MR4"), sundayW3]);
    await dbRejects(raw(insertPlan, [uid("MR4"), uid("ASM1"), addDays(W3, 2), W3, "LEAVE", true, uid("ASM1")]), "23514", /route_plans_joint_visit_consistency/);
    await dbRejects(raw(insertPlan, [uid("MR4"), uid("ASM1"), addDays(W3, 2), W3, "TRAINING", true, uid("ASM1")]), "23514", /route_plans_joint_visit_consistency/);
    await raw(insertPlan, [uid("MR4"), uid("ASM1"), sundayW3, W3, "HOLIDAY", false, null]);
    await owner("DELETE FROM public.route_plans WHERE mr_user_id = $1 AND plan_date = $2::date", [uid("MR4"), sundayW3]);
    await dbRejects(
      raw("INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by) VALUES ($1, 1, 'ASM_PLANNED', $2)", [route.MR1_SUN_LEAVE, uid("ASM1")]),
      "42501", "ROUTE_NOT_WORKDAY",
    );
    await dbRejects(
      raw("INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by) VALUES ($1, 1, 'ASM_PLANNED', $2)", [route.MR2_THU_TRAINING, uid("ASM1")]),
      "42501", "ROUTE_NOT_WORKDAY",
    );

    // --- Who can be planned for.
    fails(await call("ASM1", "POST", "/api/routes", plan("MR1", W1)), 409, "ROUTE_ALREADY_EXISTS");
    fails(await call("ASM1", "POST", "/api/routes", plan("MR1", addDays(W1, 1), { publish: true })), 409, "ROUTE_ALREADY_EXISTS");
    fails(await call("ASM1", "POST", "/api/routes", plan("MR3", W1)), 403, "MR_NOT_DIRECT_REPORT");
    fails(await call("ASM1", "POST", "/api/routes", plan("ASM1", W1)), 403, "MR_NOT_DIRECT_REPORT");
    fails(await call("ASM1", "POST", "/api/routes", { ...plan("MR1", W1), mr_user_id: crypto.randomUUID() }), 403, "MR_NOT_DIRECT_REPORT");
    fails(await call("ASM1", "POST", "/api/routes", plan("RBM1", W3)), 403, "MR_NOT_DIRECT_REPORT"); // the hierarchy trigger means a non-MR can never be a direct report
    fails(await call("ASM1", "POST", "/api/routes", plan("MR_OFF", W3)), 400, "MR_NOT_ACTIVE");
    // The failed attempts left no trace.
    assert.equal(Number((await owner<{ n: string }>("SELECT count(*) AS n FROM public.route_plans WHERE mr_user_id = $1", [uid("MR1")]))[0]!.n), 5, "MR1: yesterday + today + Mon + Tue draft + Sun");
    assert.equal((await owner("SELECT 1 FROM public.route_plans WHERE mr_user_id = ANY($1::uuid[])", [[uid("RBM1"), uid("MR_OFF")]])).length, 0);

    // --- Targets: ACTIVE doctors / chemists inside an Area currently assigned to the MR, else nothing is saved.
    const refusals: Array<[string, Json]> = [
      ["a PENDING_APPROVAL doctor", doc(ent.DP!)], ["a REJECTED doctor", doc(ent.DR!)], ["an INACTIVE doctor", doc(ent.DI!)],
      ["a PENDING_APPROVAL chemist", chem(ent.CP!)], ["an INACTIVE chemist", chem(ent.CI!)],
      ["a doctor in another MR's Area", doc(ent.DO2!)], ["a chemist in another MR's Area", chem(ent.CO2!)],
      ["a doctor in another team's Area", doc(ent.DO3!)], ["a doctor that does not exist", doc(crypto.randomUUID())],
    ];
    for (const [label, target] of refusals) {
      const error = fails(await call("ASM1", "POST", "/api/routes", plan("MR1", addDays(W3, 3), { stops: [stopOf(doc(ent.DA!)), stopOf(target)] })), 400, "TARGET_NOT_IN_MR_AREA");
      assert.ok(error, label);
    }
    assert.equal((await owner("SELECT 1 FROM public.route_plans WHERE plan_date = $1::date", [addDays(W3, 3)])).length, 0, "the whole plan rolls back, stops and all");
    assert.equal((await owner("SELECT 1 FROM public.route_plan_stops s JOIN public.route_plans p ON p.id = s.route_plan_id WHERE p.plan_date = $1::date", [addDays(W3, 3)])).length, 0);
    // MR4 holds no Area at all: nothing can be planned for them except target-free days.
    fails(await call("ASM1", "POST", "/api/routes", plan("MR4", addDays(W3, 3), { stops: [stopOf(doc(ent.DA!))] })), 400, "TARGET_NOT_IN_MR_AREA");

    // "Currently assigned": once the ASM unassigns MR2's Area, its doctors stop being plannable for MR2; reassigning restores it.
    const unassign = () =>
      as("ASM1", (c) =>
        c.query("UPDATE public.area_assignments SET unassigned_at = now(), unassigned_by = $2 WHERE area_id = $1 AND unassigned_at IS NULL", [ids.BLR_A2, uid("ASM1")]),
      );
    await unassign();
    fails(await call("ASM1", "POST", "/api/routes", plan("MR2", addDays(W3, 3), { stops: [stopOf(doc(ent.DO2!))] })), 400, "TARGET_NOT_IN_MR_AREA");
    fails(await call("ASM1", "POST", "/api/routes", plan("MR2", addDays(W3, 3), { stops: [stopOf(chem(ent.CO2!))] })), 400, "TARGET_NOT_IN_MR_AREA");
    await as("ASM1", (c) => c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [ids.BLR_A2, uid("MR2"), uid("ASM1")]));
    ok(await call("ASM1", "POST", "/api/routes", plan("MR2", addDays(W3, 3), { stops: [stopOf(doc(ent.DO2!), chem(ent.CO2!))] })), 201);
    route.MR2_W3_THU = (await owner<{ id: string }>("SELECT id FROM public.route_plans WHERE mr_user_id = $1 AND plan_date = $2::date", [uid("MR2"), addDays(W3, 3)]))[0]!.id;

    // The same guard, straight at the table: an ACTIVE doctor outside the MR's Area is refused by the trigger itself.
    await dbRejects(
      as("ASM1", async (c) => {
        const { rows } = await c.query<{ id: string }>("SELECT id FROM public.route_plan_stops WHERE route_plan_id = $1 LIMIT 1", [route.MR2_W3_THU]);
        await c.query("INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id) VALUES ($1, 'DOCTOR', $2)", [rows[0]!.id, ent.DA]);
      }),
      "42501", "TARGET_NOT_IN_MR_AREA",
    );

    // --- Several MAIN_GATE doctors sharing one GPS pin may be planned on the same route (no coordinate uniqueness anywhere).
    const gate = await owner<{ id: string; facility_type: string; status: string; latitude: number; longitude: number }>(
      "SELECT id, facility_type::text AS facility_type, status::text AS status, latitude, longitude FROM public.doctors WHERE id = ANY($1::uuid[])",
      [[ent.MG1, ent.MG2, ent.MG3]],
    );
    assert.ok(gate.every((d) => d.facility_type === "MAIN_GATE" && d.status === "ACTIVE" && d.latitude === 12.9 && d.longitude === 77.6), "three ACTIVE MAIN_GATE doctors on one pin");
    const gateRoute = ok(await call("ASM1", "POST", "/api/routes", plan("MR1", addDays(W1, 2), { stops: [stopOf(doc(ent.MG1!)), stopOf(doc(ent.MG2!)), stopOf(doc(ent.MG3!))] })), 201).route as Json;
    route.MR1_WED_GATE = gateRoute.id;
    assert.deepEqual(gateRoute.stops.map((s: Json) => s.targets[0].doctor_id), [ent.MG1, ent.MG2, ent.MG3]);
    const pins = new Set(gateRoute.stops.map((s: Json) => `${s.targets[0].latitude},${s.targets[0].longitude}`));
    assert.deepEqual([...pins], ["12.9,77.6"], "all three stops sit on the identical pin");
    // ... even all in one stop.
    const oneStop = ok(await call("ASM1", "POST", "/api/routes", plan("MR1", addDays(W1, 3), { stops: [stopOf(doc(ent.MG1!), doc(ent.MG2!), doc(ent.MG3!))] })), 201).route as Json;
    route.MR1_THU_GATE = oneStop.id;
    assert.equal(oneStop.stops[0].targets.length, 3);

    // --- A second ASM plans for their own team, independently.
    const other = ok(await call("ASM2", "POST", "/api/routes", plan("MR3", W1, { stops: [stopOf(doc(ent.DO3!))] })), 201).route as Json;
    route.MR3_MON = other.id;
    assert.equal(other.planned_by_user_id, uid("ASM2"));
    fails(await call("ASM2", "POST", "/api/routes", plan("MR1", addDays(W3, 4))), 403, "MR_NOT_DIRECT_REPORT");
  });

  /* ======================================================================================================== */
  it("3. editing, reordering and deleting before the midnight-IST cutoff; from 00:00 IST on the route date everything is ROUTE_LOCKED", async () => {
    const [d1, d2] = [ent.DA!, ent.DB!];
    const created = ok(await call("ASM1", "POST", "/api/routes", plan("MR1", W2, { is_joint_visit_day: true, stops: [stopOf(doc(d1)), stopOf(doc(d2), chem(ent.CB!, true))] })), 201).route as Json;
    route.MR1_W2_MON = created.id;
    assert.deepEqual(created.stops.map((s: Json) => s.targets[0].doctor_id), [d1, d2]);
    const firstStopIds = created.stops.map((s: Json) => s.id);

    // Reorder (Stop 1 <-> Stop 2): the whole ordered list is replaced; day type, joint flag and publication are untouched.
    const reordered = ok(await call("ASM1", "PATCH", `/api/routes/${created.id}`, { stops: [stopOf(doc(d2), chem(ent.CB!, true)), stopOf(doc(d1))] })).route as Json;
    assert.deepEqual(reordered.stops.map((s: Json) => [s.sequence, s.targets[0].doctor_id]), [[1, d2], [2, d1]]);
    assert.equal(reordered.stops[0].targets.length, 2, "Stop 1 keeps its linked chemist");
    assert.deepEqual([reordered.day_type, reordered.status, reordered.is_joint_visit_day, reordered.joint_visit_asm_user_id], ["WORKDAY", "PUBLISHED", true, uid("ASM1")]);
    assert.ok(reordered.stops.every((s: Json) => !firstStopIds.includes(s.id)), "the planned stops were replaced, not mutated");
    assert.equal(await stopCount(created.id), 2);
    assert.equal(await targetCount(created.id), 3);
    // Mixed edits: an unchanged request body still works, and publish / joint toggle in the same call.
    const toggled = ok(await call("ASM1", "PATCH", `/api/routes/${created.id}`, { publish: false, is_joint_visit_day: false })).route as Json;
    assert.deepEqual([toggled.status, toggled.published_at, toggled.is_joint_visit_day, toggled.joint_visit_asm_user_id, toggled.stops.length], ["DRAFT", null, false, null, 2]);
    const republished = ok(await call("ASM1", "PATCH", `/api/routes/${created.id}`, { publish: true, is_joint_visit_day: true })).route as Json;
    assert.deepEqual([republished.status, republished.is_joint_visit_day, republished.joint_visit_asm_user_id], ["PUBLISHED", true, uid("ASM1")]);
    assert.ok(republished.published_at);
    // Out-of-area targets cannot be sneaked in through an edit either, and a failed edit changes nothing.
    fails(await call("ASM1", "PATCH", `/api/routes/${created.id}`, { stops: [stopOf(doc(ent.DO2!))] }), 400, "TARGET_NOT_IN_MR_AREA");
    fails(await call("ASM1", "PATCH", `/api/routes/${created.id}`, { stops: [stopOf(doc(d1)), stopOf(doc(ent.DP!))] }), 400, "TARGET_NOT_IN_MR_AREA");
    const afterFailure = ok(await call("ASM1", "GET", `/api/routes/${created.id}`)).route as Json;
    assert.deepEqual(afterFailure.stops.map((s: Json) => [s.sequence, s.targets[0].doctor_id]), [[1, d2], [2, d1]], "a rejected edit rolls back completely");

    // The deferrable (route_plan_id, sequence) key: a swap in two statements works only with SET CONSTRAINTS DEFERRED.
    const stopsOf = (routeId: string) => owner<{ id: string; sequence: number }>("SELECT id, sequence FROM public.route_plan_stops WHERE route_plan_id = $1 ORDER BY sequence", [routeId]);
    const [s1, s2] = await stopsOf(created.id);
    await assert.rejects(
      as("ASM1", (c) => c.query("UPDATE public.route_plan_stops SET sequence = 1 WHERE id = $1", [s2!.id])),
      (err: unknown) => (err as PgErr).code === "23505" && /route_plan_stops_plan_sequence_key/.test((err as PgErr).message),
      "immediate mode rejects a transient duplicate",
    );
    await as("ASM1", async (c) => {
      await c.query("SET CONSTRAINTS public.route_plan_stops_plan_sequence_key DEFERRED");
      await c.query("UPDATE public.route_plan_stops SET sequence = 1 WHERE id = $1", [s2!.id]);
      await c.query("UPDATE public.route_plan_stops SET sequence = 2 WHERE id = $1", [s1!.id]);
    });
    assert.deepEqual((await stopsOf(created.id)).map((s) => s.id), [s2!.id, s1!.id], "deferred check lets two stops trade places");
    await dbRejects(
      as("ASM1", async (c) => {
        await c.query("SET CONSTRAINTS public.route_plan_stops_plan_sequence_key DEFERRED");
        await c.query("UPDATE public.route_plan_stops SET sequence = 1 WHERE id = $1", [s1!.id]); // genuine duplicate left at COMMIT
      }),
      "23505", /route_plan_stops_plan_sequence_key/,
    );

    // Switching to LEAVE clears the stops and the joint flag; back to WORKDAY with stops in one call also works.
    const leave = ok(await call("ASM1", "PATCH", `/api/routes/${created.id}`, { day_type: "LEAVE" })).route as Json;
    assert.deepEqual([leave.day_type, leave.stops.length, leave.is_joint_visit_day, leave.joint_visit_asm_user_id], ["LEAVE", 0, false, null]);
    assert.equal(await stopCount(created.id), 0);
    assert.equal(await targetCount(created.id), 0);
    const back = ok(await call("ASM1", "PATCH", `/api/routes/${created.id}`, { day_type: "WORKDAY", stops: [stopOf(doc(d1)), stopOf(doc(d2))] })).route as Json;
    assert.deepEqual([back.day_type, back.stops.map((s: Json) => s.sequence)], ["WORKDAY", [1, 2]]);
    // WORKDAY -> HOLIDAY / TRAINING also clears.
    assert.equal(ok(await call("ASM1", "PATCH", `/api/routes/${created.id}`, { day_type: "TRAINING", is_joint_visit_day: false })).route.stops.length, 0);
    assert.equal(await stopCount(created.id), 0);

    // Sunday edits: a Sunday LEAVE can be turned into an explicit WORKDAY (with stops) and back; non-working rules still apply.
    const sunday = addDays(W2, 6);
    const sun = ok(await call("ASM1", "POST", "/api/routes", plan("MR1", sunday, { day_type: "LEAVE" })), 201).route as Json;
    assert.equal(ok(await call("ASM1", "PATCH", `/api/routes/${sun.id}`, { day_type: "WORKDAY" })).route.day_type, "WORKDAY");
    const sunStops = ok(await call("ASM1", "PATCH", `/api/routes/${sun.id}`, { day_type: "WORKDAY", stops: [stopOf(doc(d1))] })).route as Json;
    assert.deepEqual([sunStops.day_type, sunStops.stops.length], ["WORKDAY", 1]);
    assert.equal(ok(await call("ASM1", "PATCH", `/api/routes/${sun.id}`, { day_type: "LEAVE" })).route.stops.length, 0);
    fails(await call("ASM1", "PATCH", `/api/routes/${sun.id}`, { stops: [stopOf(doc(d1))] }), 409, "ROUTE_NOT_WORKDAY");
    fails(await call("ASM1", "PATCH", `/api/routes/${sun.id}`, { is_joint_visit_day: true }), 400, "JOINT_VISIT_REQUIRES_WORKDAY");
    fails(await call("ASM1", "PATCH", `/api/routes/${sun.id}`, { day_type: "LEAVE", stops: [stopOf(doc(d1))] }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "PATCH", `/api/routes/${sun.id}`, { day_type: "HOLIDAY", is_joint_visit_day: true }), 400, "VALIDATION_ERROR");
    assert.equal(ok(await call("ASM1", "PATCH", `/api/routes/${sun.id}`, { day_type: "HOLIDAY" })).route.day_type, "HOLIDAY");
    assert.equal(await stopCount(sun.id), 0);

    // Only the owning ASM edits: other ASMs and every other role get a clean 404 / 403, never a leak.
    fails(await call("ASM2", "PATCH", `/api/routes/${created.id}`, { publish: false }), 404, "ROUTE_NOT_FOUND");
    fails(await call("ASM2", "DELETE", `/api/routes/${created.id}`), 404, "ROUTE_NOT_FOUND");
    fails(await call("ASM1", "PATCH", `/api/routes/${crypto.randomUUID()}`, { publish: false }), 404, "ROUTE_NOT_FOUND");
    for (const who of ["MR1", "RBM1", "SM", "CEO"]) {
      fails(await call(who, "POST", "/api/routes", plan("MR1", addDays(W3, 5))), 403, "FORBIDDEN");
      fails(await call(who, "PATCH", `/api/routes/${created.id}`, { publish: false }), 403, "FORBIDDEN");
      fails(await call(who, "DELETE", `/api/routes/${created.id}`), 403, "FORBIDDEN");
    }

    // Delete a future route: stops and targets go with it; a repeat is a clean 404.
    const doomed = ok(await call("ASM1", "POST", "/api/routes", plan("MR1", addDays(W2, 2), { stops: [stopOf(doc(d1), chem(ent.CA!, true)), stopOf(doc(d2))] })), 201).route as Json;
    assert.equal(await targetCount(doomed.id), 3);
    assert.equal((await call("ASM1", "DELETE", `/api/routes/${doomed.id}`)).status, 204);
    assert.equal((await owner("SELECT 1 FROM public.route_plans WHERE id = $1", [doomed.id])).length, 0);
    assert.equal(await stopCount(doomed.id), 0);
    assert.equal(await targetCount(doomed.id), 0);
    fails(await call("ASM1", "GET", `/api/routes/${doomed.id}`), 404, "ROUTE_NOT_FOUND");
    fails(await call("ASM1", "DELETE", `/api/routes/${doomed.id}`), 404, "ROUTE_NOT_FOUND");
    fails(await call("ASM1", "PATCH", `/api/routes/${doomed.id}`, { publish: false }), 404, "ROUTE_NOT_FOUND");

    // ---- Midnight IST lock. Tomorrow is the last plannable day; today and the past are locked.
    const tomorrowPlan = ok(await call("ASM1", "POST", "/api/routes", plan("MR4", tomorrow, { day_type: "TRAINING" })), 201).route as Json;
    assert.equal(tomorrowPlan.plan_date, tomorrow, "plan_date > IST today is still open");
    assert.equal(ok(await call("ASM1", "PATCH", `/api/routes/${tomorrowPlan.id}`, { day_type: "HOLIDAY" })).route.day_type, "HOLIDAY");
    assert.equal((await call("ASM1", "DELETE", `/api/routes/${tomorrowPlan.id}`)).status, 204);

    for (const date of [today, yesterday, addDays(today, -30)]) {
      fails(await call("ASM1", "POST", "/api/routes", plan("MR4", date, { day_type: "TRAINING" })), 409, "ROUTE_LOCKED");
      fails(await call("ASM1", "POST", "/api/routes", plan("MR1", date, { day_type: "LEAVE" })), 409, "ROUTE_LOCKED");
      if (isoWeekday(date) !== 7) fails(await call("ASM1", "POST", "/api/routes", plan("MR1", date, { stops: [stopOf(doc(d1))] })), 409, "ROUTE_LOCKED");
    }
    const lockedIds = [route.MR2_TODAY_DRAFT!, route.MR1_YESTERDAY!, ...(route.MR1_TODAY ? [route.MR1_TODAY] : [])];
    const [lockedMr2, lockedYesterday] = lockedIds;
    for (const id of lockedIds) {
      fails(await call("ASM1", "PATCH", `/api/routes/${id}`, { publish: true }), 409, "ROUTE_LOCKED");
      fails(await call("ASM1", "PATCH", `/api/routes/${id}`, { day_type: "HOLIDAY" }), 409, "ROUTE_LOCKED");
      fails(await call("ASM1", "PATCH", `/api/routes/${id}`, { stops: [stopOf(doc(d1))] }), 409, "ROUTE_LOCKED");
      fails(await call("ASM1", "DELETE", `/api/routes/${id}`), 409, "ROUTE_LOCKED");
    }
    assert.equal((await owner("SELECT 1 FROM public.route_plans WHERE id = ANY($1::uuid[])", [[lockedMr2, lockedYesterday]])).length, 2, "nothing was changed or deleted");
    assert.equal((await owner<{ status: string }>("SELECT status::text AS status FROM public.route_plans WHERE id = $1", [route.MR2_TODAY_DRAFT]))[0]!.status, "DRAFT");

    // The database enforces the same cutoff whatever the API pre-checks do (these never reach the API's own guard).
    const lockedPlan = route.MR2_TODAY_DRAFT!;
    await dbRejects(as("ASM1", (c) => c.query("UPDATE public.route_plans SET updated_at = now() WHERE id = $1", [lockedPlan])), "42501", "ROUTE_LOCKED");
    await dbRejects(as("ASM1", (c) => c.query("UPDATE public.route_plans SET day_type = 'LEAVE' WHERE id = $1", [lockedPlan])), "42501", "ROUTE_LOCKED");
    await dbRejects(as("ASM1", (c) => c.query("DELETE FROM public.route_plans WHERE id = $1", [lockedPlan])), "42501", "ROUTE_LOCKED");
    await dbRejects(as("ASM1", (c) => c.query("UPDATE public.route_plans SET status = 'DRAFT' WHERE id = $1", [route.MR1_YESTERDAY])), "42501", "ROUTE_LOCKED");
    const planInsert = "INSERT INTO public.route_plans (mr_user_id, planned_by, plan_date, week_start_date, day_type, status) VALUES ($1, $2, $3::date, $4::date, 'TRAINING', 'DRAFT')";
    await dbRejects(as("ASM1", (c) => c.query(planInsert, [uid("MR4"), uid("ASM1"), today, routeWeekStart(today)])), "42501", "ROUTE_LOCKED");
    await dbRejects(as("ASM1", (c) => c.query(planInsert, [uid("MR4"), uid("ASM1"), yesterday, routeWeekStart(yesterday)])), "42501", "ROUTE_LOCKED");
    // Dragging a still-open route into the past (or a locked one into the future) is just as locked.
    await dbRejects(as("ASM1", (c) => c.query("UPDATE public.route_plans SET plan_date = $2::date WHERE id = $1", [created.id, today])), "42501", "ROUTE_LOCKED");
    await dbRejects(as("ASM1", (c) => c.query("UPDATE public.route_plans SET plan_date = $2::date WHERE id = $1", [lockedPlan, W2])), "42501", "ROUTE_LOCKED");
    const stop = ids.MR2_TODAY_STOP!;
    const stopInsert = "INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by) VALUES ($1, 2, 'ASM_PLANNED', $2)";
    await dbRejects(as("ASM1", (c) => c.query(stopInsert, [lockedPlan, uid("ASM1")])), "42501", "ROUTE_LOCKED");
    await dbRejects(as("ASM1", (c) => c.query("UPDATE public.route_plan_stops SET sequence = 5 WHERE id = $1", [stop])), "42501", "ROUTE_LOCKED");
    await dbRejects(as("ASM1", (c) => c.query("DELETE FROM public.route_plan_stops WHERE id = $1", [stop])), "42501", "ROUTE_LOCKED");
    await dbRejects(
      as("ASM1", (c) => c.query("INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id) VALUES ($1, 'DOCTOR', $2)", [stop, ent.DO2])),
      "42501", "ROUTE_LOCKED",
    );
    await dbRejects(as("ASM1", (c) => c.query("DELETE FROM public.route_stop_targets WHERE route_plan_stop_id = $1", [stop])), "42501", "ROUTE_LOCKED");
    assert.equal(await stopCount(lockedPlan), 1);
    assert.equal(await targetCount(lockedPlan), 1, "the locked stop and its target are intact");

  });

  /* ======================================================================================================== */
  it("4. visibility and data silos: MR sees only their own PUBLISHED routes, the joint-visit flag is hidden from the CEO, managers are read-only", async () => {
    const weekEnd = addDays(W1, 6);
    const range = `from=${W1}&to=${weekEnd}`;
    const list = async (who: string, extra = "") => ok(await call(who, "GET", `/api/routes?${range}${extra}`)).items as Json[];
    const dates = (items: Json[]) => items.map((r) => `${r.mr.id === uid("MR1") ? "MR1" : r.mr.id === uid("MR2") ? "MR2" : "other"}@${r.plan_date}`);

    // The MR: own PUBLISHED days only, never the Tuesday draft, never a colleague's routes.
    const mr1 = await list("MR1");
    assert.deepEqual(dates(mr1), [`MR1@${W1}`, `MR1@${addDays(W1, 2)}`, `MR1@${addDays(W1, 3)}`, `MR1@${weekEnd}`]);
    assert.ok(mr1.every((r) => r.status === "PUBLISHED" && r.mr.id === uid("MR1")));
    assert.ok(!mr1.some((r) => r.id === route.MR1_TUE_DRAFT));
    assert.deepEqual(await list("MR1", `&mrId=${uid("MR2")}`), [], "asking for a colleague's routes returns nothing");
    assert.deepEqual(await list("MR1", `&mrId=${uid("MR1")}`), mr1);
    assert.equal((await list("MR2")).length, 4, "MR2: joint Monday, Thursday training, Saturday, Sunday holiday");
    fails(await call("MR1", "GET", `/api/routes/${route.MR1_TUE_DRAFT}`), 404, "ROUTE_NOT_FOUND");
    fails(await call("MR1", "GET", `/api/routes/${route.MR2_MON_JOINT}`), 404, "ROUTE_NOT_FOUND");
    fails(await call("MR2", "GET", `/api/routes/${route.MR1_MON}`), 404, "ROUTE_NOT_FOUND");
    fails(await call("MR1", "GET", `/api/routes/${crypto.randomUUID()}`), 404, "ROUTE_NOT_FOUND");
    assert.equal(ok(await call("MR1", "GET", `/api/routes/${route.MR1_MON}`)).route.id, route.MR1_MON);
    // The default window is the current IST Monday-Sunday week.
    const current = ok(await call("MR1", "GET", "/api/routes"));
    assert.deepEqual([current.from, current.to], [routeWeekStart(today), addDays(routeWeekStart(today), 6)]);
    assert.ok(current.items.every((r: Json) => r.plan_date >= current.from && r.plan_date <= current.to && r.status === "PUBLISHED"));
    const lone = ok(await call("MR1", "GET", `/api/routes?to=${weekEnd}`));
    assert.deepEqual([lone.from, lone.to], [W1, weekEnd], "a lone `to` opens a 7-day window ending there");

    // The owning ASM sees drafts too, for their own team only.
    const asm1 = await list("ASM1");
    assert.equal(asm1.length, 9, "MR1: Mon, Tue draft, Wed, Thu, Sun + MR2: Mon, Thu, Sat, Sun");
    assert.ok(asm1.some((r) => r.id === route.MR1_TUE_DRAFT && r.status === "DRAFT"));
    assert.deepEqual(asm1.map((r) => r.plan_date), [...asm1.map((r) => r.plan_date)].sort(), "ordered by date");
    assert.equal((await list("ASM1", `&mrId=${uid("MR1")}`)).length, 5);
    assert.deepEqual((await list("ASM2")).map((r) => r.id), [route.MR3_MON], "ASM2 sees only MR3");
    assert.deepEqual(await list("ASM2", `&mrId=${uid("MR1")}`), []);
    fails(await call("ASM2", "GET", `/api/routes/${route.MR1_MON}`), 404, "ROUTE_NOT_FOUND");
    // Subtree managers (RBM1 owns both ASMs), Senior Manager and CEO read everything under them; RBM2 owns nothing.
    for (const who of ["RBM1", "SM", "CEO"]) {
      const items = await list(who);
      assert.equal(items.length, 10, `${who} reads the whole subtree`);
      assert.ok(items.some((r) => r.id === route.MR1_TUE_DRAFT), `${who} reads drafts`);
      assert.equal(ok(await call(who, "GET", `/api/routes/${route.MR3_MON}`)).route.id, route.MR3_MON);
    }
    assert.deepEqual(await list("RBM2"), []);
    fails(await call("RBM2", "GET", `/api/routes/${route.MR1_MON}`), 404, "ROUTE_NOT_FOUND");

    // Keyset pagination (limit 4 -> 4 + 4 + 1), no gaps and no duplicates.
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const body: Json = ok(await call("ASM1", "GET", `/api/routes?${range}&limit=4${cursor ? `&cursor=${cursor}` : ""}`));
      seen.push(...body.items.map((r: Json) => r.id));
      cursor = body.next_cursor;
      if (!cursor) break;
    }
    assert.deepEqual(seen, asm1.map((r) => r.id));
    assert.equal(cursor, null);

    // The joint-visit flag: MR, ASM, RBM and SENIOR_MANAGER receive it; the CEO's payload has no such keys at all.
    for (const who of ["MR2", "ASM1", "RBM1", "SM"]) {
      const r = ok(await call(who, "GET", `/api/routes/${route.MR2_MON_JOINT}`)).route as Json;
      assert.deepEqual([r.is_joint_visit_day, r.joint_visit_asm_user_id], [true, uid("ASM1")], `${who} sees the joint visit day`);
      const fromList = (await list(who)).find((x) => x.id === route.MR2_MON_JOINT)!;
      assert.deepEqual([fromList.is_joint_visit_day, fromList.joint_visit_asm_user_id], [true, uid("ASM1")]);
    }
    const mrPlain = ok(await call("MR1", "GET", `/api/routes/${route.MR1_MON}`)).route as Json;
    assert.deepEqual([mrPlain.is_joint_visit_day, mrPlain.joint_visit_asm_user_id], [false, null], "present (false / null) on a normal day for the MR");
    const ceoRoute = ok(await call("CEO", "GET", `/api/routes/${route.MR2_MON_JOINT}`)).route as Json;
    assert.equal("is_joint_visit_day" in ceoRoute, false);
    assert.equal("joint_visit_asm_user_id" in ceoRoute, false);
    for (const item of await list("CEO")) assert.ok(!("is_joint_visit_day" in item) && !("joint_visit_asm_user_id" in item));
    const ceoStart = ok(await call("CEO", "GET", `/api/routes/${route.MR1_MON}`)).route as Json;
    assert.deepEqual(Object.keys(ceoStart).sort(), ["created_at", "day_type", "eod_note", "id", "mr", "navigation_started_at", "plan_date", "planned_by_user_id", "published_at", "route_ended_at", "route_started_at", "status", "stops", "updated_at", "week_start_date"]);
    assert.deepEqual(Object.keys(mrPlain).sort(), [...Object.keys(ceoStart), "is_joint_visit_day", "joint_visit_asm_user_id"].sort());
    assert.deepEqual(Object.keys(mrPlain.mr).sort(), ["employee_code", "full_name", "id"]);
    assert.ok(!JSON.stringify(mrPlain).includes("password"), "no user columns beyond the explicit projection");

    // RBM / Senior Manager / CEO (and the MR) are read-only on routes.
    const before = (await owner<{ n: string }>("SELECT count(*) AS n FROM public.route_plans"))[0]!.n;
    for (const who of ["RBM1", "RBM2", "SM", "CEO", "MR1"]) {
      fails(await call(who, "POST", "/api/routes", plan("MR1", addDays(W3, 5))), 403, "FORBIDDEN");
      fails(await call(who, "PATCH", `/api/routes/${route.MR1_MON}`, { publish: false }), 403, "FORBIDDEN");
      fails(await call(who, "DELETE", `/api/routes/${route.MR1_MON}`), 403, "FORBIDDEN");
    }
    assert.equal((await owner<{ n: string }>("SELECT count(*) AS n FROM public.route_plans"))[0]!.n, before);
    assert.equal((await owner<{ status: string }>("SELECT status::text AS status FROM public.route_plans WHERE id = $1", [route.MR1_MON]))[0]!.status, "PUBLISHED");
    // Even straight at the table, managers above the ASM cannot write plans (RLS), and an MR cannot rewrite their own plan.
    for (const who of ["RBM1", "SM", "CEO"]) {
      await assert.rejects(
        as(who, (c) => c.query("INSERT INTO public.route_plans (mr_user_id, planned_by, plan_date, week_start_date, day_type, status) VALUES ($1, $2, $3::date, $4::date, 'TRAINING', 'DRAFT')", [uid("MR4"), uid(who), addDays(W3, 5), W3])),
        (err: unknown) => (err as PgErr).code === "42501",
      );
      assert.equal((await as(who, (c) => c.query("UPDATE public.route_plans SET status = 'DRAFT', published_at = NULL WHERE id = $1", [route.MR1_MON]))).rowCount, 0);
      assert.equal((await as(who, (c) => c.query("DELETE FROM public.route_plans WHERE id = $1", [route.MR1_MON]))).rowCount, 0);
    }
    // An MR can only touch lifecycle columns of today's route; rewriting the plan itself is refused (RLS / column grants).
    await assert.rejects(as("MR1", (c) => c.query("UPDATE public.route_plans SET day_type = 'LEAVE' WHERE id = $1", [route.MR1_MON])), (err: unknown) => (err as PgErr).code === "42501");
    assert.equal((await owner<{ day_type: string }>("SELECT day_type::text AS day_type FROM public.route_plans WHERE id = $1", [route.MR1_MON]))[0]!.day_type, "WORKDAY");
  });

  /* ======================================================================================================== */
  it("5. Start Navigation: only MRs, only today's PUBLISHED WORKDAY, freezes LEAST(total_visit_count + 1, 9) questions once, idempotently", async () => {
    // --- Never startable.
    fails(await call("MR1", "POST", `/api/routes/${route.MR1_MON}/start`, {}), 409, "NAVIGATION_NOT_TODAY"); // a future PUBLISHED workday
    fails(await call("MR1", "POST", `/api/routes/${route.MR1_TUE_DRAFT}/start`, {}), 404, "ROUTE_NOT_FOUND"); // a DRAFT
    fails(await call("MR1", "POST", `/api/routes/${route.MR1_SUN_LEAVE}/start`, {}), 409, "ROUTE_NOT_WORKDAY"); // a LEAVE day
    fails(await call("MR1", "POST", `/api/routes/${route.MR1_YESTERDAY}/start`, {}), 409, "ROUTE_NOT_WORKDAY");
    fails(await call("MR2", "POST", `/api/routes/${route.MR1_MON}/start`, {}), 404, "ROUTE_NOT_FOUND"); // someone else's route
    fails(await call("MR1", "POST", `/api/routes/${route.MR2_MON_JOINT}/start`, {}), 404, "ROUTE_NOT_FOUND");
    fails(await call("MR1", "POST", `/api/routes/${route.MR2_TODAY_DRAFT}/start`, {}), 404, "ROUTE_NOT_FOUND");
    fails(await call("MR1", "POST", `/api/routes/${crypto.randomUUID()}/start`, {}), 404, "ROUTE_NOT_FOUND");
    fails(await call("MR3", "POST", `/api/routes/${route.MR3_TODAY_LEAVE}/start`, {}), 409, "ROUTE_NOT_WORKDAY");
    for (const id of [route.MR1_MON, route.MR1_SUN_LEAVE, route.MR1_TUE_DRAFT]) {
      const row = (await owner<{ r: Date | null; n: Date | null }>("SELECT route_started_at AS r, navigation_started_at AS n FROM public.route_plans WHERE id = $1", [id]))[0]!;
      assert.deepEqual([row.r, row.n], [null, null], "a refused start changes nothing");
    }
    assert.equal(Number((await owner<{ n: string }>("SELECT count(*) AS n FROM public.questionnaire_instances"))[0]!.n), 0);

    // --- The database refuses the same things on its own.
    await dbRejects(as("MR1", (c) => c.query("UPDATE public.route_plans SET route_started_at = now() WHERE id = $1", [route.MR1_MON])), "42501", "NAVIGATION_NOT_TODAY");
    await dbRejects(as("MR1", (c) => c.query("UPDATE public.route_plans SET navigation_started_at = now(), route_started_at = now() WHERE id = $1", [route.MR1_MON])), "42501", "NAVIGATION_NOT_TODAY");
    const staleStop = (await owner<{ id: string }>("SELECT id FROM public.route_plan_stops WHERE route_plan_id = $1 ORDER BY sequence LIMIT 1", [route.MR1_MON]))[0]!.id;
    const insertForm = "INSERT INTO public.questionnaire_instances (target_type, doctor_id, mr_user_id, route_plan_stop_id, visit_number, source_type, questions_snapshot, status) VALUES ('DOCTOR', $1, $2, $3, $4, 'STATIC_BANK', '[]'::jsonb, 'PENDING')";
    await dbRejects(as("MR1", (c) => c.query(insertForm, [ent.DA, uid("MR1"), staleStop, 1])), "42501", "NAVIGATION_NOT_STARTED");

    // --- Today's PUBLISHED workday: D0 (0 visits) + linked C0, D2 (2 visits), D12 (12 visits), independent C3 (3 visits).
    const started = ok(await call("MR1", "POST", `/api/routes/${route.MR1_TODAY}/start`, {})).route as Json;
    assert.ok(started.route_started_at && started.navigation_started_at, "both timestamps are set");
    assert.equal(started.status, "PUBLISHED");
    assert.deepEqual(started.stops.map((s: Json) => s.sequence), [1, 2, 3, 4]);
    const targets = started.stops.flatMap((s: Json) => s.targets as Json[]);
    assert.equal(targets.length, 5);
    const byEntity = (id: string) => targets.find((t: Json) => t.doctor_id === id || t.chemist_id === id)!;
    const expectVisit = (id: string, visit: number, kind: "D" | "C") => {
      const q = byEntity(id).questionnaire as Json;
      assert.ok(q, `a form is frozen for ${id}`);
      assert.equal(q.visit_number, visit);
      assert.equal(q.source_type, "STATIC_BANK");
      assert.equal(q.status, "PENDING");
      assert.equal(q.submitted_at, null);
      assert.equal(q.questions.length, 5, "exactly 5 questions");
      assert.deepEqual(q.questions.map((x: Json) => x.question_key), [1, 2, 3, 4, 5].map((n) => `${kind}_V${visit}_Q${n}`), "the right visit's questions, in order");
      assert.ok(q.questions.every((x: Json) => x.layer === 1 && typeof x.question_bank_id === "string" && Array.isArray(x.options)));
      assert.ok(!JSON.stringify(q.questions).includes("LAYER2") && !JSON.stringify(q.questions).includes("OFF_V3"), "layer 2 / inactive questions are never frozen");
    };
    expectVisit(ent.D0!, 1, "D"); // total_visit_count 0  -> Visit 1
    expectVisit(ent.C0!, 1, "C");
    expectVisit(ent.D2!, 3, "D"); // total_visit_count 2  -> Visit 3
    expectVisit(ent.D12!, 9, "D"); // total_visit_count 12 -> capped at Visit 9
    expectVisit(ent.C3!, 4, "C"); // chemist, 3 visits -> Visit 4
    for (const t of targets) {
      assert.equal(typeof t.latitude, "number");
      assert.equal(typeof t.longitude, "number");
      assert.equal("lat" in t || "lng" in t, false);
    }
    assert.deepEqual(byEntity(ent.D12!).total_visit_count, 12);
    // The linked chemist shares D0's stop and form set.
    assert.equal(started.stops[0].targets.length, 2);

    const rowsOf = () =>
      owner<{ id: string; visit_number: number; questions_snapshot: unknown; created_at: Date }>(
        `SELECT q.id, q.visit_number, q.questions_snapshot, q.created_at
         FROM public.questionnaire_instances q JOIN public.route_plan_stops s ON s.id = q.route_plan_stop_id
         WHERE s.route_plan_id = $1 ORDER BY q.id`, [route.MR1_TODAY],
      );
    const frozen = await rowsOf();
    assert.equal(frozen.length, 5);

    // --- Idempotent: change the world, call again, nothing moves.
    await owner("UPDATE public.question_bank SET question_text = 'EDITED AFTER FREEZE' WHERE target_type = 'DOCTOR' AND layer = 1 AND visit_number = 1");
    await owner("UPDATE public.doctors SET total_visit_count = 1 WHERE id = $1", [ent.D0]);
    const again = ok(await call("MR1", "POST", `/api/routes/${route.MR1_TODAY}/start`, {})).route as Json;
    assert.equal(again.route_started_at, started.route_started_at, "same route_started_at");
    assert.equal(again.navigation_started_at, started.navigation_started_at, "same navigation_started_at");
    assert.equal(again.updated_at, started.updated_at, "a repeat call does not even touch the plan");
    assert.deepEqual(await rowsOf(), frozen, "no new rows, no changed rows, identical frozen questions");
    const formsOf = (r: Json) => r.stops.flatMap((s: Json) => s.targets.map((t: Json) => t.questionnaire));
    assert.deepEqual(formsOf(again), formsOf(started), "the frozen forms are identical, down to the question text");
    assert.ok(!JSON.stringify(again).includes("EDITED AFTER FREEZE"));
    const d0Again = again.stops.flatMap((s: Json) => s.targets as Json[]).find((t: Json) => t.doctor_id === ent.D0)!;
    assert.deepEqual([d0Again.total_visit_count, d0Again.questionnaire.visit_number], [1, 1], "the live count moved on, the frozen form did not");
    const third = ok(await call("MR1", "POST", `/api/routes/${route.MR1_TODAY}/start`, {})).route as Json;
    assert.deepEqual(formsOf(third), formsOf(started));
    assert.equal((await rowsOf()).length, 5);
    // The ON CONFLICT key is real: a duplicate row is refused by the database.
    const firstStop = started.stops[0].id as string;
    await assert.rejects(
      owner(insertForm, [ent.D0, uid("MR1"), firstStop, 1]),
      (err: unknown) => (err as PgErr).code === "23505" && /questionnaire_instances_stop_target_key/.test((err as PgErr).message),
    );
    // Starting does not make the day editable for the ASM, and the route stays visible as started to everyone above.
    fails(await call("ASM1", "PATCH", `/api/routes/${route.MR1_TODAY}`, { publish: false }), 409, "ROUTE_LOCKED");
    assert.equal(ok(await call("ASM1", "GET", `/api/routes/${route.MR1_TODAY}`)).route.navigation_started_at, started.navigation_started_at);
    assert.equal(ok(await call("CEO", "GET", `/api/routes/${route.MR1_TODAY}`)).route.stops[0].targets[0].questionnaire.visit_number, 1);
    // Other MRs still cannot start (or read) it.
    fails(await call("MR2", "POST", `/api/routes/${route.MR1_TODAY}/start`, {}), 404, "ROUTE_NOT_FOUND");

    // --- Database guards on the freeze itself (an MR inserting forms directly).
    const stop2 = started.stops[1].id as string; // D2, 2 visits -> expected visit 3
    await dbRejects(as("MR1", (c) => c.query(insertForm, [ent.D0, uid("MR1"), stop2, 1])), "42501", "QUESTIONNAIRE_VISIT_MISMATCH");
    await dbRejects(as("MR1", (c) => c.query(insertForm, [ent.D2, uid("MR1"), stop2, 9])), "42501", "QUESTIONNAIRE_VISIT_MISMATCH");
    const notStartedStop = ids.MR2_TODAY_STOP!; // MR2's draft: navigation never started
    await dbRejects(as("MR2", (c) => c.query(insertForm, [ent.DO2, uid("MR2"), notStartedStop, 1])), "42501", "NAVIGATION_NOT_STARTED");

    // --- A question bank with a hole for a planned visit fails the whole start and rolls it back (no partial bundle).
    await owner("DELETE FROM public.route_plans WHERE id = $1", [route.MR3_TODAY_LEAVE]); // MR3 (Mysore) swaps today's leave for a workday
    const mr3Route = await seedRoute("MR3", today, "WORKDAY", "PUBLISHED");
    await seedStop(mr3Route, 1, [{ doctor: ent.DO3 }]); // DO3 has 0 visits -> Visit 1
    await owner("UPDATE public.question_bank SET is_active = false WHERE target_type = 'DOCTOR' AND layer = 1 AND visit_number = 1");
    fails(await call("MR3", "POST", `/api/routes/${mr3Route}/start`, {}), 409, "QUESTION_BANK_INCOMPLETE");
    const rolledBack = (await owner<{ r: Date | null; n: Date | null }>("SELECT route_started_at AS r, navigation_started_at AS n FROM public.route_plans WHERE id = $1", [mr3Route]))[0]!;
    assert.deepEqual([rolledBack.r, rolledBack.n], [null, null], "the failed start is rolled back");
    await owner("UPDATE public.question_bank SET is_active = true WHERE target_type = 'DOCTOR' AND layer = 1 AND visit_number = 1");
    const recovered = ok(await call("MR3", "POST", `/api/routes/${mr3Route}/start`, {})).route as Json;
    assert.equal(recovered.stops[0].targets[0].questionnaire.visit_number, 1);
    assert.equal(recovered.stops[0].targets[0].questionnaire.questions[0].question_text, "EDITED AFTER FREEZE", "a fresh freeze reads the bank as it is now");
    assert.equal(recovered.stops[0].targets[0].questionnaire.questions.length, 5);
  });

  /* ======================================================================================================== */
  it("5b. Start Navigation refuses a ghost route: a planned target that RLS hides or that is no longer ACTIVE is a 409 ROUTE_TERRITORY_CHANGED and nothing is stamped or frozen", async () => {
    // MR2's seeded draft for today (stop 1: DO2, submitted BY MR2 in their own Area BLR_A2) is published directly: an ASM can
    // never publish today. Territory, not authorship, decides what an MR can read (drizzle/0010 tightens
    // doctors_request_select / chemists_request_select), so once the Area is unassigned even DO2 disappears. Stop 2 later
    // plans DG, an ASM-submitted doctor in the same Area, for the same check on a row MR2 never authored.
    const ghostRoute = route.MR2_TODAY_DRAFT!;
    await owner("UPDATE public.route_plans SET status = 'PUBLISHED', published_at = now() WHERE id = $1", [ghostRoute]);
    await makeEntity("doctor", "DG", "ASM1", "RBM1", "BLR_A2_M1");
    // MR2 also submitted a doctor that is still awaiting approval, and a chemist that is already ACTIVE, in BLR_A2.
    const pendingId = await makeEntity("doctor", "DP", "MR2", null, "BLR_A2_M1");
    const chemistId = await makeEntity("chemist", "CP", "MR2", "ASM1", "BLR_A2_M1");
    let ghostStop: string | null = null;
    const listedBy = async (who: string, path: string) => ((ok(await call(who, "GET", `${path}?limit=100`)).items as Json[]).map((r) => r.id as string));
    const unassignBlrA2 = async () => {
      // (Assignments are history: unassigning ends the row, it is never deleted.)
      const ended = await owner(
        "UPDATE public.area_assignments SET unassigned_at = now(), unassigned_by = $3 WHERE area_id = $1 AND mr_user_id = $2 AND unassigned_at IS NULL RETURNING id",
        [ids.BLR_A2, uid("MR2"), uid("ASM1")],
      );
      assert.equal(ended.length, 1, "MR2 held BLR_A2");
    };
    const reassignBlrA2 = () =>
      owner("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [ids.BLR_A2, uid("MR2"), uid("ASM1")]);
    const untouched = async () => {
      const row = (await owner<{ r: Date | null; n: Date | null }>("SELECT route_started_at AS r, navigation_started_at AS n FROM public.route_plans WHERE id = $1", [ghostRoute]))[0]!;
      assert.deepEqual([row.r, row.n], [null, null], "route_started_at / navigation_started_at stay NULL");
      assert.equal(
        Number((await owner<{ n: string }>(
          "SELECT count(*) AS n FROM public.questionnaire_instances q JOIN public.route_plan_stops s ON s.id = q.route_plan_stop_id WHERE s.route_plan_id = $1", [ghostRoute],
        ))[0]!.n),
        0,
        "zero questionnaire_instances rows",
      );
    };
    const expectGhost = async () => {
      const error = fails(await call("MR2", "POST", `/api/routes/${ghostRoute}/start`, {}), 409, "ROUTE_TERRITORY_CHANGED");
      assert.match(String(error.details?.message), /no longer active in your assigned territory/);
      await untouched();
    };

    try {
      // --- While assigned, MR2 sees everything they submitted in BLR_A2, whatever its status.
      const doctorsBefore = await listedBy("MR2", "/api/doctors");
      assert.ok(doctorsBefore.includes(ent.DO2!) && doctorsBefore.includes(pendingId), "assigned: own ACTIVE and PENDING_APPROVAL doctors are visible");
      assert.ok(doctorsBefore.includes(ent.DG!), "assigned: the ASM-submitted doctor is visible through the Area");
      assert.ok((await listedBy("MR2", "/api/chemists")).includes(chemistId), "assigned: own chemist is visible");

      // --- The Area is unassigned from MR2 after planning: even DO2, a doctor SUBMITTED BY MR2, is hidden by RLS
      // (the route holds only DO2 at this point), together with MR2's other submissions there.
      await unassignBlrA2();
      try {
        const doctorsAfter = await listedBy("MR2", "/api/doctors");
        for (const [label, id] of [["MR2's own ACTIVE doctor", ent.DO2!], ["MR2's own PENDING_APPROVAL doctor", pendingId], ["the ASM-submitted doctor", ent.DG!]] as const) {
          assert.ok(!doctorsAfter.includes(id), `unassigned: ${label} disappears from GET /api/doctors`);
          fails(await call("MR2", "GET", `/api/doctors/${id}`), 404, "DOCTOR_NOT_FOUND");
        }
        assert.ok(!(await listedBy("MR2", "/api/chemists")).includes(chemistId), "unassigned: MR2's own chemist disappears from GET /api/chemists");
        fails(await call("MR2", "GET", `/api/chemists/${chemistId}`), 404, "CHEMIST_NOT_FOUND");
        assert.equal(
          (await as("MR2", (c) => c.query("SELECT id FROM public.doctors WHERE created_by = $1", [uid("MR2")]))).rows.length,
          0,
          "the database hides every row MR2 submitted in the unassigned Area",
        );
        // Their manager chain still sees them (only MR visibility is tightened).
        assert.ok((await listedBy("ASM1", "/api/doctors")).includes(ent.DO2!), "the ASM still sees MR2's doctor");
        await expectGhost();

        // DG (not authored by MR2) is a ghost target too.
        ghostStop = await seedStop(ghostRoute, 2, [{ doctor: ent.DG }]);
        await expectGhost();
        await owner("DELETE FROM public.route_plan_stops WHERE id = $1", [ghostStop]);
        ghostStop = null;
      } finally {
        await reassignBlrA2();
      }
      // Reassigned: everything is visible again and the route starts to be valid.
      const doctorsBack = await listedBy("MR2", "/api/doctors");
      assert.ok(doctorsBack.includes(ent.DO2!) && doctorsBack.includes(pendingId), "reassigned: MR2's own submissions are visible again");
      ghostStop = await seedStop(ghostRoute, 2, [{ doctor: ent.DG }]);

      // --- The Area is back and DG is visible again, but a planned doctor was deactivated after planning.
      await owner("UPDATE public.doctors SET status = 'INACTIVE' WHERE id = $1", [ent.DO2]);
      try {
        await expectGhost();
      } finally {
        await owner("UPDATE public.doctors SET status = 'ACTIVE' WHERE id = $1", [ent.DO2]);
      }
    } finally {
      if (ghostStop) await owner("DELETE FROM public.route_plan_stops WHERE id = $1", [ghostStop]);
      await owner("UPDATE public.route_plans SET status = 'DRAFT', published_at = NULL WHERE id = $1", [ghostRoute]);
    }
  });

  /* ======================================================================================================== */
  it("6. My Planner is a private diary for every role: CRUD, search, range, cursor paging, and nobody (not even the CEO or the manager) can reach it", async () => {
    const T = (hour: number, day = 1) => `2027-03-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
    const roles = ["MR1", "ASM1", "RBM1", "SM", "CEO"] as const;
    const mine: Record<string, { a: Json; b: Json }> = {};

    for (const who of roles) {
      const label = users[who]!.role;
      const a = ok(await call(who, "POST", "/api/my-planner", { title: `${label} dentist appointment`, notes: "Bring the X-ray", starts_at: T(9), ends_at: T(10) }), 201).event as Json;
      const b = ok(await call(who, "POST", "/api/my-planner", { title: `${label} board review`, starts_at: T(14), ends_at: T(15), is_all_day: false }), 201).event as Json;
      mine[who] = { a, b };
      assert.deepEqual(Object.keys(a).sort(), ["created_at", "ends_at", "id", "is_all_day", "notes", "starts_at", "title", "updated_at"], "no user_id in the response");
      assert.deepEqual([a.title, a.notes, a.is_all_day, b.notes], [`${label} dentist appointment`, "Bring the X-ray", false, null]);
      assert.equal(Date.parse(a.starts_at), Date.parse(T(9)));

      // List: only my two, ordered by start; every filter works.
      const all = ok(await call(who, "GET", "/api/my-planner")).items as Json[];
      assert.deepEqual(all.map((e) => e.id), [a.id, b.id], `${label} sees only their own events`);
      const q = (s: string) => call(who, "GET", `/api/my-planner?${s}`);
      assert.deepEqual(ok(await q("search=dentist")).items.map((e: Json) => e.id), [a.id], "search matches the title");
      assert.deepEqual(ok(await q("search=x-ray")).items.map((e: Json) => e.id), [a.id], "search matches the notes, case-insensitively");
      assert.deepEqual(ok(await q("search=nothing-like-this")).items, []);
      assert.deepEqual(ok(await q(`from=${encodeURIComponent(T(13))}&to=${encodeURIComponent(T(16))}`)).items.map((e: Json) => e.id), [b.id], "events overlapping the window");
      assert.deepEqual(ok(await q(`from=${encodeURIComponent(T(10))}&to=${encodeURIComponent(T(11))}`)).items.map((e: Json) => e.id), [a.id], "an event ending exactly at `from` still overlaps");
      assert.deepEqual(ok(await q(`from=${encodeURIComponent(T(1, 2))}`)).items, [], "nothing after the window");
      assert.deepEqual(ok(await q(`to=${encodeURIComponent(T(8))}`)).items, [], "nothing before the window");
      const page1 = ok(await q("limit=1"));
      assert.deepEqual(page1.items.map((e: Json) => e.id), [a.id]);
      assert.equal(page1.next_cursor, a.id);
      const page2 = ok(await q(`limit=1&cursor=${page1.next_cursor}`));
      assert.deepEqual(page2.items.map((e: Json) => e.id), [b.id]);
      assert.equal(page2.next_cursor, null);

      // Update.
      const updated = ok(await call(who, "PATCH", `/api/my-planner/${a.id}`, { title: `${label} dentist (moved)`, notes: null, is_all_day: true })).event as Json;
      assert.deepEqual([updated.title, updated.notes, updated.is_all_day], [`${label} dentist (moved)`, null, true]);
      assert.ok(Date.parse(updated.updated_at) >= Date.parse(a.updated_at));
      assert.equal(ok(await call(who, "GET", `/api/my-planner/${a.id}`)).event.title, `${label} dentist (moved)`);
      assert.equal(ok(await call(who, "PATCH", `/api/my-planner/${a.id}`, { starts_at: T(8), ends_at: T(11) })).event.ends_at, T(11));
      // ends_at < starts_at: caught by the shared contract when both are sent, by the database check when only one is.
      fails(await call(who, "PATCH", `/api/my-planner/${a.id}`, { starts_at: T(12), ends_at: T(11) }), 400, "VALIDATION_ERROR");
      fails(await call(who, "POST", "/api/my-planner", { title: "backwards", starts_at: T(12), ends_at: T(11) }), 400, "VALIDATION_ERROR");
      fails(await call(who, "PATCH", `/api/my-planner/${a.id}`, { ends_at: T(7) }), 400, "INVALID_TIME_RANGE");
      fails(await call(who, "PATCH", `/api/my-planner/${a.id}`, { starts_at: T(23) }), 400, "INVALID_TIME_RANGE");
      assert.equal(ok(await call(who, "GET", `/api/my-planner/${a.id}`)).event.ends_at, T(11), "a rejected update changes nothing");
      // Strict bodies.
      fails(await call(who, "PATCH", `/api/my-planner/${a.id}`, { user_id: uid("CEO") }), 400, "VALIDATION_ERROR");
      fails(await call(who, "PATCH", `/api/my-planner/${a.id}`, {}), 400, "VALIDATION_ERROR");
      fails(await call(who, "POST", "/api/my-planner", { title: "x", starts_at: T(1), ends_at: T(2), user_id: uid("CEO") }), 400, "VALIDATION_ERROR");
      fails(await call(who, "POST", "/api/my-planner", { title: "  ", starts_at: T(1), ends_at: T(2) }), 400, "VALIDATION_ERROR");
      fails(await call(who, "POST", "/api/my-planner", { title: "x", starts_at: "tomorrow", ends_at: T(2) }), 400, "VALIDATION_ERROR");
      fails(await call(who, "GET", "/api/my-planner?user_id=" + uid("CEO")), 400, "VALIDATION_ERROR");
    }
    assert.equal(Number((await owner<{ n: string }>("SELECT count(*) AS n FROM public.user_calendar_events"))[0]!.n), 10);

    // --- Privacy over HTTP: every other user (manager, CEO, peers) gets the same 404 as for a missing event.
    const secret = mine.MR1!.a;
    for (const who of ["ASM1", "RBM1", "SM", "CEO", "ASM2", "MR2"]) {
      fails(await call(who, "GET", `/api/my-planner/${secret.id}`), 404, "EVENT_NOT_FOUND");
      fails(await call(who, "PATCH", `/api/my-planner/${secret.id}`, { title: "hijacked" }), 404, "EVENT_NOT_FOUND");
      fails(await call(who, "DELETE", `/api/my-planner/${secret.id}`), 404, "EVENT_NOT_FOUND");
      const theirs = ok(await call(who, "GET", "/api/my-planner?limit=100")).items as Json[];
      assert.ok(!theirs.some((e) => e.id === secret.id || e.id === mine.MR1!.b.id), `${who}'s list never includes the MR's events`);
      assert.deepEqual(ok(await call(who, "GET", `/api/my-planner?search=${encodeURIComponent("dentist")}&limit=100`)).items.filter((e: Json) => e.id === secret.id), []);
    }
    fails(await call("MR1", "GET", `/api/my-planner/${crypto.randomUUID()}`), 404, "EVENT_NOT_FOUND");
    fails(await call("MR1", "GET", `/api/my-planner/${mine.CEO!.a.id}`), 404, "EVENT_NOT_FOUND");
    // A cursor pointing at somebody else's event leaks no position in their diary.
    const foreignCursor = ok(await call("ASM1", "GET", `/api/my-planner?cursor=${secret.id}`)).items as Json[];
    assert.ok(foreignCursor.every((e) => e.id !== mine.MR1!.a.id && e.id !== mine.MR1!.b.id));
    const intact = (await owner<{ title: string; user_id: string }>("SELECT title, user_id FROM public.user_calendar_events WHERE id = $1", [secret.id]))[0]!;
    assert.deepEqual([intact.title, intact.user_id], ["MR dentist (moved)", uid("MR1")], "never hijacked");

    // --- Privacy inside the database: RLS (calendar_self_only) alone, no API filter in the way.
    const readAll = (who: string) => as(who, async (c) => (await c.query("SELECT id, user_id FROM public.user_calendar_events")).rows as Array<{ id: string; user_id: string }>);
    for (const who of ["CEO", "ASM1", "RBM1", "SM", "MR2"]) {
      const rows = await readAll(who);
      assert.ok(rows.every((r) => r.user_id === uid(who)), `${who} can only ever read their own rows`);
      assert.ok(!rows.some((r) => r.id === secret.id));
      const peek = await as(who, (c) => c.query("SELECT 1 FROM public.user_calendar_events WHERE user_id = $1", [uid("MR1")]));
      assert.equal(peek.rowCount, 0);
      const byId = await as(who, (c) => c.query("SELECT 1 FROM public.user_calendar_events WHERE id = $1", [secret.id]));
      assert.equal(byId.rowCount, 0);
      assert.equal((await as(who, (c) => c.query("UPDATE public.user_calendar_events SET title = 'hijacked' WHERE id = $1", [secret.id]))).rowCount, 0, `${who} cannot update`);
      assert.equal((await as(who, (c) => c.query("UPDATE public.user_calendar_events SET title = 'hijacked' WHERE user_id = $1", [uid("MR1")]))).rowCount, 0);
      assert.equal((await as(who, (c) => c.query("DELETE FROM public.user_calendar_events WHERE id = $1", [secret.id]))).rowCount, 0, `${who} cannot delete`);
      assert.equal((await as(who, (c) => c.query("DELETE FROM public.user_calendar_events WHERE user_id <> $1", [uid(who)]))).rowCount, 0, `${who} cannot mass-delete other people's events`);
      // Nor can they write one *as* somebody else, or hand their own row to another user.
      await assert.rejects(
        as(who, (c) => c.query("INSERT INTO public.user_calendar_events (user_id, title, starts_at, ends_at) VALUES ($1, 'planted', now(), now())", [uid("MR1")])),
        (err: unknown) => (err as PgErr).code === "42501",
        `${who} cannot plant an event in the MR's diary`,
      );
      if (who !== "MR2") { // MR2 never created an event, so has no row to give away
        await assert.rejects(
          as(who, (c) => c.query("UPDATE public.user_calendar_events SET user_id = $2 WHERE user_id = $1", [uid(who), uid("MR1")])),
          (err: unknown) => (err as PgErr).code === "42501",
          `${who} cannot hand their own event to another user`,
        );
      }
    }
    assert.equal((await readAll("MR1")).length, 2, "the MR sees their own two events");
    assert.equal(Number((await owner<{ n: string }>("SELECT count(*) AS n FROM public.user_calendar_events"))[0]!.n), 10, "nothing was planted, moved or deleted");
    assert.equal((await owner("SELECT 1 FROM public.user_calendar_events WHERE title IN ('planted', 'hijacked')")).length, 0);

    // --- Delete: each user removes their own events; a repeat is a 404.
    for (const who of roles) {
      assert.equal((await call(who, "DELETE", `/api/my-planner/${mine[who]!.a.id}`)).status, 204);
      fails(await call(who, "DELETE", `/api/my-planner/${mine[who]!.a.id}`), 404, "EVENT_NOT_FOUND");
      fails(await call(who, "GET", `/api/my-planner/${mine[who]!.a.id}`), 404, "EVENT_NOT_FOUND");
      assert.deepEqual(ok(await call(who, "GET", "/api/my-planner")).items.map((e: Json) => e.id), [mine[who]!.b.id]);
    }
    assert.equal(Number((await owner<{ n: string }>("SELECT count(*) AS n FROM public.user_calendar_events"))[0]!.n), 5);
  });
});
