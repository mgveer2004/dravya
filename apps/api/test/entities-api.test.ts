import "./support/quiet.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { Role } from "@dravya/shared";
import { createApp } from "../src/app.ts";
import { createJwtService } from "../src/auth/jwt.ts";
import { hashPassword } from "../src/auth/password.ts";
import { parseRelocateArgs, relocateEntity, RelocationError } from "../src/db/relocate-entity.ts";
import { createSessions, type Sessions } from "../src/db/session.ts";
import type { DbClient } from "../src/db/types.ts";
import { notifyMonthlyEntityAdditions } from "../src/routes/reports.ts";
import { createTestDatabase, type TestDatabase } from "./support/pglite.ts";

/* Parsed HTTP bodies are asserted field by field; typing every response shape would only add noise. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Res = { status: number; body: any };
type Json = Record<string, any>;
/* eslint-enable @typescript-eslint/no-explicit-any */

const DOCTOR_CODE = /^DHC\d{2}HCPA\d{4}$/;
const CHEMIST_CODE = /^DHC\d{2}PHRA\d{4}$/;

/**
 * Step 3B: doctors, chemists, the two-level approval queue, same-RBM multi-clinic matching, in-app
 * notifications, the monthly zone-count report and the relocation CLI, over real Express HTTP against
 * an in-memory PGlite database. Nothing here can reach Supabase. One scenario runs top to bottom, so
 * each test builds on the state left by the previous one.
 */
describe("entities API: doctors, chemists, approvals, matching, notifications, reports (HTTP + PGlite)", () => {
  let database: TestDatabase;
  let sessions: Sessions;
  let server: Server;
  let port: number;
  const jwt = createJwtService("t".repeat(64));
  const users: Record<string, { id: string; role: Role }> = {};
  const ids: Record<string, string> = {};
  const docs: Record<string, Json> = {};
  let phone = 0;

  const owner = async <T>(text: string, params: unknown[] = []) => (await database.pg.query<T>(text, params)).rows;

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

  const addUser = async (key: string, role: Role, manager: string | null) => {
    phone += 1;
    const [row] = await owner<{ id: string }>(
      `INSERT INTO public.users (full_name, email, phone, role, manager_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, false) RETURNING id`,
      [key, `${key.toLowerCase()}@dravya.test`, `+91984000${String(phone).padStart(4, "0")}`, role, manager ? users[manager]!.id : null, await hashPassword("EntitiesApi123")],
    );
    users[key] = { id: row!.id, role };
  };

  const doctorBody = (micro: string, over: Json = {}): Json => ({
    micro_area_id: ids[micro],
    full_name: "Dr. Placeholder",
    facility_type: "FRONT_DOOR",
    latitude: 12.9716,
    longitude: 77.5946,
    pin_accuracy_meters: 8,
    ...over,
  });
  const chemistBody = (micro: string, over: Json = {}): Json => ({
    micro_area_id: ids[micro],
    name: "Placeholder Pharmacy",
    latitude: 12.9716,
    longitude: 77.5946,
    pin_accuracy_meters: 8,
    ...over,
  });
  const submitDoctor = async (who: string, micro: string, over: Json = {}) =>
    ok(await call(who, "POST", "/api/doctors", doctorBody(micro, over)), 201).doctor as Json;
  const submitChemist = async (who: string, micro: string, over: Json = {}) =>
    ok(await call(who, "POST", "/api/chemists", chemistBody(micro, over)), 201).chemist as Json;
  const approve = (who: string, type: "doctor" | "chemist", id: string) =>
    call(who, "POST", `/api/approvals/${type}/${id}/approve`, {});
  const notes = async (who: string, type?: string) => {
    const items = ok(await call(who, "GET", "/api/notifications?limit=100")).items as Json[];
    return type ? items.filter((n) => n.type === type) : items;
  };
  const doctorSeq = async () => (await owner<{ v: string; called: boolean }>("SELECT last_value::text AS v, is_called AS called FROM app.doctor_code_seq"))[0]!;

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

    await addUser("CEO", "CEO", null);
    await addUser("SM", "SENIOR_MANAGER", "CEO");
    await addUser("SM2", "SENIOR_MANAGER", "CEO");
    await addUser("RBM1", "RBM", "SM");
    await addUser("RBM2", "RBM", "SM");
    await addUser("ASM1", "ASM", "RBM1");
    await addUser("ASM2", "ASM", "RBM1");
    await addUser("ASM3", "ASM", "RBM2");
    await addUser("MR1", "MR", "ASM1");
    await addUser("MR2", "MR", "ASM1");
    await addUser("MR3", "MR", "ASM2");
    await addUser("MR4", "MR", "ASM3");

    const [ka] = await owner<{ id: string }>(
      "INSERT INTO public.states (code, name, senior_manager_user_id) VALUES ('KA', 'Karnataka', $1) RETURNING id",
      [users.SM!.id],
    );
    // BLR + MYS belong to RBM1; HYD to RBM2 (a different RBM: never matched against RBM1's doctors).
    const regions = [["BLR", "Bengaluru", "RBM1", "ASM1", "JAY"], ["MYS", "Mysore", "RBM1", "ASM2", "KUV"], ["HYD", "Hyderabad", "RBM2", "ASM3", "BAN"]] as const;
    for (const [code, name, rbm, asm, areaCode] of regions) {
      const [city] = await owner<{ id: string }>("INSERT INTO public.cities (state_id, code, name) VALUES ($1, $2, $3) RETURNING id", [ka!.id, code, name]);
      await owner("INSERT INTO public.region_rbm_assignments (city_id, rbm_id, assigned_by) VALUES ($1, $2, $3)", [city!.id, users[rbm]!.id, users.SM!.id]);
      const [zone] = await owner<{ id: string }>("INSERT INTO public.zones (city_id, name, asm_id) VALUES ($1, 'ZONE 1', $2) RETURNING id", [city!.id, users[asm]!.id]);
      const [area] = await owner<{ id: string }>(
        `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, created_by)
         VALUES ($1, $2, $3, $4, $5, 1, $6) RETURNING id`,
        [city!.id, zone!.id, `${name} Area`, `${code}-${areaCode}-01`, areaCode, users[rbm]!.id],
      );
      ids[`${code}_A1`] = area!.id;
      for (const n of code === "BLR" ? [1, 2] : [1]) {
        const [micro] = await owner<{ id: string }>(
          "INSERT INTO public.micro_areas (area_id, name, created_by) VALUES ($1, $2, $3) RETURNING id",
          [area!.id, `Block ${n}`, users[rbm]!.id],
        );
        ids[`${code}_M${n}`] = micro!.id;
      }
    }
    // MR2 stays unassigned on purpose: no territory, no access.
    for (const [mr, asm, area] of [["MR1", "ASM1", "BLR_A1"], ["MR3", "ASM2", "MYS_A1"], ["MR4", "ASM3", "HYD_A1"]] as const) {
      await as(asm, (c) =>
        c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [ids[area], users[mr]!.id, users[asm]!.id]),
      );
    }
  });

  after(async () => {
    server?.close();
    await database?.close();
  });

  it("is default-deny: 401 without a token, role allow-lists, and strict bodies (mass assignment)", async () => {
    fails(await call(null, "GET", "/api/doctors"), 401, "UNAUTHORIZED");
    fails(await call(null, "GET", "/api/notifications"), 401, "UNAUTHORIZED");
    fails(await call("RBM1", "POST", "/api/doctors", doctorBody("BLR_M1")), 403, "FORBIDDEN");
    fails(await call("CEO", "POST", "/api/chemists", chemistBody("BLR_M1")), 403, "FORBIDDEN");
    fails(await call("MR1", "GET", "/api/approvals"), 403, "FORBIDDEN");
    fails(await call("MR1", "GET", "/api/doctor-matches"), 403, "FORBIDDEN");
    fails(await call("ASM1", "GET", "/api/doctor-matches"), 403, "FORBIDDEN");
    fails(await call("RBM1", "GET", "/api/reports/monthly-entity-additions"), 403, "FORBIDDEN");
    fails(await call("RBM1", "PATCH", `/api/doctors/${crypto.randomUUID()}`, { phone: "+919800000000" }), 403, "FORBIDDEN");
    fails(await call("MR1", "PATCH", `/api/doctors/${crypto.randomUUID()}`, { phone: "+919800000000" }), 404, "DOCTOR_NOT_FOUND");

    for (const protectedColumn of [{ status: "ACTIVE" }, { code: "DHC26HCPA9999" }, { approved_by: users.ASM1!.id }, { created_by: users.CEO!.id }, { total_visit_count: 9 }, { submitted_by_role: "CEO" }, { identity_group_id: crypto.randomUUID() }]) {
      const error = fails(await call("MR1", "POST", "/api/doctors", doctorBody("BLR_M1", { full_name: "Dr. Mass Assign", ...protectedColumn })), 400, "VALIDATION_ERROR");
      assert.ok(error.details.length > 0, "unknown keys are rejected, never ignored");
    }
    fails(await call("MR1", "POST", "/api/doctors", doctorBody("BLR_M1", { latitude: 61 })), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "POST", "/api/doctors", doctorBody("BLR_M1", { full_name: "Dr. Bad Pin", longitude: 20 })), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "GET", "/api/doctors?limit=101"), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "GET", "/api/doctors/not-a-uuid"), 400, "VALIDATION_ERROR");
    assert.equal((await owner("SELECT 1 FROM public.doctors")).length, 0, "nothing was written by the rejected requests");
  });

  it("1. MR submits, ASM approves: code is NULL until approval, a rejection burns no ID, codes are gap-free", async () => {
    const before = await doctorSeq();
    assert.equal(before.called, false);

    const a = await submitDoctor("MR1", "BLR_M1", {
      full_name: "Dr. Anil Sharma", clinic_name: "Sharma Clinic", medical_reg_number: "KMC-12345", date_of_birth: "1975-03-02",
      specialty: "Cardiologist", qualification: "MD", category: "A", phone: "+91 98450 11111",
    });
    docs.A = a;
    assert.equal(a.status, "PENDING_APPROVAL");
    assert.equal(a.code, null, "no permanent code while pending");
    assert.equal(a.submitted_by.role, "MR");
    assert.equal(a.submitted_by.id, users.MR1!.id);
    assert.equal(a.total_visit_count, 0);
    assert.equal(a.territory.region.code, "BLR");
    assert.equal(a.territory.zone.name, "ZONE 1");
    assert.equal(a.territory.area.code, "BLR-JAY-01");
    assert.equal(a.territory.micro_area.name, "Block 1");
    for (const forbidden of ["identity_group_id", "normalized_name", "normalized_reg_number", "created_by", "approved_by", "push_token"]) {
      assert.equal(forbidden in a, false, `${forbidden} must never be exposed`);
    }
    assert.equal((await notes("ASM1", "ENTITY_SUBMITTED")).length, 1, "the submitter's ASM is told");

    const b = await submitDoctor("MR1", "BLR_M1", { full_name: "Dr. Rejected Person", clinic_name: "Reject Clinic" });
    docs.B = b;
    fails(await call("ASM1", "POST", `/api/approvals/doctor/${b.id}/reject`, {}), 400, "VALIDATION_ERROR");
    const rejected = ok(await call("ASM1", "POST", `/api/approvals/doctor/${b.id}/reject`, { reason: "Clinic does not exist at this address" }));
    assert.deepEqual([rejected.status, rejected.code], ["REJECTED", null]);
    assert.equal((await notes("MR1", "ENTITY_REJECTED")).length, 1);
    assert.deepEqual(await doctorSeq(), before, "a rejected submission never draws a number");

    // Who may decide: not the MR, not an ASM outside the chain, not the RBM (they decide ASM submissions).
    fails(await approve("MR1", "doctor", a.id), 403, "FORBIDDEN");
    fails(await approve("ASM2", "doctor", a.id), 404, "ENTITY_NOT_FOUND");
    fails(await approve("ASM3", "doctor", a.id), 404, "ENTITY_NOT_FOUND");
    fails(await approve("RBM1", "doctor", a.id), 403, "NOT_YOUR_APPROVAL");
    assert.equal((await owner<{ status: string }>("SELECT status::text FROM public.doctors WHERE id = $1", [a.id]))[0]!.status, "PENDING_APPROVAL");

    const approved = ok(await approve("ASM1", "doctor", a.id));
    assert.match(approved.code, DOCTOR_CODE);
    assert.ok(approved.code.endsWith("0001"), "first approval draws number 1 (the rejection left no gap)");
    assert.equal(approved.status, "ACTIVE");
    fails(await approve("ASM1", "doctor", a.id), 409, "NOT_PENDING_APPROVAL");
    fails(await call("ASM1", "POST", `/api/approvals/doctor/${a.id}/reject`, { reason: "too late" }), 409, "NOT_PENDING_APPROVAL");
    docs.A = ok(await call("MR1", "GET", `/api/doctors/${a.id}`)).doctor;
    assert.equal(docs.A!.code, approved.code);
    assert.equal(docs.A!.status, "ACTIVE");

    assert.equal((await notes("MR1", "ENTITY_APPROVED")).length, 1);
    assert.equal((await notes("RBM1", "ENTITY_ASM_APPROVED")).length, 1, "the RBM is informed of an ASM approval");

    const c = await submitDoctor("MR1", "BLR_M2", { full_name: "Dr. Second Doctor", clinic_name: "Second Clinic" });
    docs.C = c;
    assert.ok(ok(await approve("ASM1", "doctor", c.id)).code.endsWith("0002"), "numbers are consecutive");

    // Chemists: same lifecycle with the PHR sequence; linked doctor is validated inside territory.
    fails(await call("MR1", "POST", "/api/chemists", chemistBody("BLR_M1", { name: "Ghost Link", linked_doctor_id: crypto.randomUUID() })), 404, "LINKED_DOCTOR_NOT_FOUND");
    fails(await call("MR1", "POST", "/api/chemists", chemistBody("BLR_M1", { name: "Foreign Link", linked_doctor_id: docs.A!.id, micro_area_id: ids.HYD_M1 })), 404, "MICRO_AREA_NOT_FOUND");
    const chem = await submitChemist("MR1", "BLR_M1", { name: "MedPlus Pharmacy", owner_name: "R. Gupta", linked_doctor_id: docs.A!.id, drug_license_number: "kl-777" });
    docs.CHEM = chem;
    assert.equal(chem.code, null);
    assert.equal(chem.drug_license_number, "KL-777", "licence numbers are canonicalised to upper case");
    assert.equal(chem.linked_doctor.id, docs.A!.id);
    assert.equal(chem.linked_doctor.code, docs.A!.code);
    const chemApproved = ok(await approve("ASM1", "chemist", chem.id));
    assert.match(chemApproved.code, CHEMIST_CODE);
    assert.ok(chemApproved.code.endsWith("0001"));
    assert.equal(ok(await call("ASM1", "GET", `/api/chemists/${chem.id}`)).chemist.code, chemApproved.code);
  });

  it("2. ASM submits, RBM approves: ASMs never approve themselves, RBMs never decide MR submissions; the queue says who may act", async () => {
    const d = await submitDoctor("ASM1", "BLR_M2", { full_name: "Dr. Asm Submitted", clinic_name: "Asm Clinic" });
    docs.D = d;
    assert.equal(d.submitted_by.role, "ASM");
    assert.equal(d.code, null);
    assert.equal((await notes("RBM1", "ENTITY_SUBMITTED")).length, 1, "an ASM submission is routed to their RBM");

    const e = await submitDoctor("MR1", "BLR_M1", { full_name: "Dr. Pin Problem", clinic_name: "Pin Clinic" });
    docs.E = e;

    fails(await approve("ASM1", "doctor", d.id), 403, "NOT_YOUR_APPROVAL");
    fails(await call("ASM1", "POST", `/api/approvals/doctor/${d.id}/reject`, { reason: "reject myself" }), 403, "NOT_YOUR_APPROVAL");
    fails(await call("ASM1", "PATCH", `/api/doctors/${d.id}`, { phone: "+919845012345" }), 403, "DOCTOR_NOT_EDITABLE");
    fails(await call("RBM2", "POST", `/api/approvals/doctor/${d.id}/approve`, {}), 404, "ENTITY_NOT_FOUND");
    fails(await call("RBM1", "POST", `/api/approvals/doctor/${e.id}/reject`, { reason: "not my report" }), 403, "NOT_YOUR_APPROVAL");
    fails(await call("RBM1", "POST", `/api/approvals/doctor/${d.id}/request-pin-redrop`, { reason: "move it" }), 403, "FORBIDDEN");
    fails(await call("ASM1", "POST", `/api/approvals/pharmacy/${d.id}/approve`, {}), 400, "VALIDATION_ERROR");

    const queue = async (who: string, q = "") => ok(await call(who, "GET", `/api/approvals${q}`));
    const asmQueue = await queue("ASM1");
    assert.deepEqual(asmQueue.items.map((i: Json) => [i.id, i.can_decide]).sort(), [[e.id, true]], "an ASM's queue is their MRs' items only");
    const rbmQueue = await queue("RBM1");
    const byId = Object.fromEntries(rbmQueue.items.map((i: Json) => [i.id, i]));
    assert.equal(byId[d.id].can_decide, true);
    assert.equal(byId[e.id].can_decide, false, "RBMs see their subtree's MR items read-only");
    assert.equal(byId[d.id].entity_type, "doctor");
    assert.equal(byId[d.id].territory.region.code, "BLR");
    assert.equal(byId[d.id].submitted_by.role, "ASM");
    for (const who of ["SM", "CEO"]) {
      const items = (await queue(who)).items as Json[];
      assert.ok(items.length >= 2 && items.every((i) => i.can_decide === false), `${who} reads the queue but never decides`);
    }
    assert.equal((await queue("RBM2")).items.length, 0, "another RBM sees nothing of this Region");
    assert.equal((await queue("RBM1", "?entityType=chemist")).items.length, 0);
    assert.equal((await queue("RBM1", "?search=Asm%20Clinic")).items.length, 0, "search matches name / code, not clinic");
    assert.equal((await queue("RBM1", "?search=asm%20submitted")).items.length, 1);

    const first = await queue("RBM1", "?limit=1");
    assert.equal(first.items.length, 1);
    assert.ok(first.next_cursor);
    const second = await queue("RBM1", `?limit=1&cursor=${first.next_cursor}`);
    assert.equal(second.items.length, 1);
    assert.notEqual(second.items[0].id, first.items[0].id);
    assert.equal(second.next_cursor, null);

    const approved = ok(await approve("RBM1", "doctor", d.id));
    assert.match(approved.code, DOCTOR_CODE);
    assert.equal((await notes("ASM1", "ENTITY_APPROVED")).length, 1, "the ASM learns the RBM approved their submission");
    assert.equal((await notes("ASM1", "ENTITY_ASM_APPROVED")).length, 0);
    docs.D = ok(await call("ASM1", "GET", `/api/doctors/${d.id}`)).doctor;

    // The RBM can also approve an ASM-submitted chemist.
    const chem = await submitChemist("ASM1", "BLR_M2", { name: "Asm Chemist" });
    assert.match(ok(await approve("RBM1", "chemist", chem.id)).code, CHEMIST_CODE);
  });

  it("3. Pin re-drop: ASM requests, only the submitting MR resubmits, approval follows; no code in between", async () => {
    const e = docs.E!;
    fails(await call("ASM1", "POST", `/api/approvals/doctor/${e.id}/request-pin-redrop`, {}), 400, "VALIDATION_ERROR");
    const redrop = ok(await call("ASM1", "POST", `/api/approvals/doctor/${e.id}/request-pin-redrop`, { reason: "Pin is on the main road, not the clinic door" }));
    assert.deepEqual([redrop.status, redrop.code], ["PIN_REDROP_REQUIRED", null]);
    assert.equal((await notes("MR1", "ENTITY_PIN_REDROP_REQUESTED")).length, 1);
    assert.equal(ok(await call("MR1", "GET", `/api/doctors/${e.id}`)).doctor.rejection_reason, "Pin is on the main road, not the clinic door");

    fails(await approve("ASM1", "doctor", e.id), 409, "NOT_PENDING_APPROVAL");
    fails(await call("ASM1", "PATCH", `/api/doctors/${e.id}`, { phone: "+919845012346" }), 403, "DOCTOR_NOT_EDITABLE");
    fails(await call("MR3", "POST", `/api/doctors/${e.id}/resubmit-pin`, { latitude: 13, longitude: 77.6, pin_accuracy_meters: 5 }), 404, "DOCTOR_NOT_FOUND");
    fails(await call("ASM1", "POST", `/api/doctors/${e.id}/resubmit-pin`, { latitude: 13, longitude: 77.6, pin_accuracy_meters: 5 }), 403, "FORBIDDEN");
    fails(await call("MR1", "POST", `/api/doctors/${e.id}/resubmit-pin`, { latitude: 91, longitude: 77.6, pin_accuracy_meters: 5 }), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "POST", `/api/doctors/${e.id}/resubmit-pin`, { latitude: 13, longitude: 77.6, pin_accuracy_meters: 5, status: "ACTIVE" }), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "POST", `/api/doctors/${docs.A!.id}/resubmit-pin`, { latitude: 13, longitude: 77.6, pin_accuracy_meters: 5 }), 409, "NOT_AWAITING_PIN_REDROP");

    const resubmitted = ok(await call("MR1", "POST", `/api/doctors/${e.id}/resubmit-pin`, { latitude: 12.9352, longitude: 77.6245, pin_accuracy_meters: 4 })).doctor;
    assert.deepEqual([resubmitted.status, resubmitted.latitude, resubmitted.longitude, resubmitted.rejection_reason], ["PENDING_APPROVAL", 12.9352, 77.6245, null]);
    assert.equal(resubmitted.code, null);
    assert.equal((await notes("ASM1", "ENTITY_PIN_RESUBMITTED")).length, 1);
    fails(await call("MR1", "POST", `/api/doctors/${e.id}/resubmit-pin`, { latitude: 13, longitude: 77.6, pin_accuracy_meters: 5 }), 409, "NOT_AWAITING_PIN_REDROP");

    assert.match(ok(await approve("ASM1", "doctor", e.id)).code, DOCTOR_CODE);

    // Chemists follow the same path.
    const chem = await submitChemist("MR1", "BLR_M2", { name: "Redrop Chemist" });
    ok(await call("ASM1", "POST", `/api/approvals/chemist/${chem.id}/request-pin-redrop`, { reason: "Wrong building" }));
    assert.equal(ok(await call("MR1", "POST", `/api/chemists/${chem.id}/resubmit-pin`, { latitude: 12.95, longitude: 77.61, pin_accuracy_meters: 6 })).chemist.status, "PENDING_APPROVAL");
    assert.match(ok(await approve("ASM1", "chemist", chem.id)).code, CHEMIST_CODE);
  });

  it("4. Approved entities are locked: name, pin, code and visit count cannot change; the MR edits only profile fields", async () => {
    const a = docs.A!;
    for (const locked of [{ full_name: "Dr. Someone Else" }, { latitude: 13.1 }, { longitude: 77.1 }, { code: "DHC26HCPA9999" }, { total_visit_count: 50 }, { status: "PENDING_APPROVAL" }]) {
      fails(await call("ASM1", "PATCH", `/api/doctors/${a.id}`, locked), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "PATCH", `/api/doctors/${a.id}`, locked), 400, "VALIDATION_ERROR");
    }
    fails(await call("ASM1", "PATCH", `/api/doctors/${a.id}`, {}), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "PATCH", `/api/doctors/${a.id}`, { clinic_name: "MR Renamed Clinic" }), 400, "VALIDATION_ERROR");
    fails(await call("MR3", "PATCH", `/api/doctors/${a.id}`, { phone: "+919845099999" }), 404, "DOCTOR_NOT_FOUND");
    fails(await call("RBM1", "PATCH", `/api/doctors/${a.id}`, { phone: "+919845099999" }), 403, "FORBIDDEN");
    fails(await call("CEO", "PATCH", `/api/doctors/${a.id}`, { phone: "+919845099999" }), 403, "FORBIDDEN");
    fails(await call("ASM2", "PATCH", `/api/doctors/${a.id}`, { phone: "+919845099999" }), 404, "DOCTOR_NOT_FOUND");

    const edited = ok(await call("ASM1", "PATCH", `/api/doctors/${a.id}`, { clinic_name: "Sharma Heart Clinic", phone: "+919845012345", timings: "9-1, 5-8" })).doctor;
    assert.deepEqual([edited.clinic_name, edited.phone, edited.timings, edited.code, edited.full_name], ["Sharma Heart Clinic", "+919845012345", "9-1, 5-8", a.code, "Dr. Anil Sharma"]);

    // The database enforces the same lock whatever the API does.
    const attempts: Array<[string, unknown[]]> = [
      ["UPDATE public.doctors SET full_name = 'Dr. Hijack' WHERE id = $1", [a.id]],
      ["UPDATE public.doctors SET latitude = 20.5 WHERE id = $1", [a.id]],
      ["UPDATE public.doctors SET code = 'DHC26HCPA9999' WHERE id = $1", [a.id]],
      ["UPDATE public.doctors SET total_visit_count = 99 WHERE id = $1", [a.id]],
      ["UPDATE public.doctors SET status = 'PENDING_APPROVAL' WHERE id = $1", [a.id]],
      ["UPDATE public.doctors SET approved_by = created_by WHERE id = $1", [a.id]],
      ["SELECT identity_group_id FROM public.doctors", []],
      ["SELECT normalized_name FROM public.doctors", []],
      ["INSERT INTO public.notifications (user_id, type, title, body) VALUES ($1, 'ENTITY_APPROVED', 't', 'b')", [users.ASM1!.id]],
      ["DELETE FROM public.doctors WHERE id = $1", [a.id]],
    ];
    for (const [sql, params] of attempts) {
      await assert.rejects(as("ASM1", (c) => c.query(sql, params)), /permission denied|Locked column|immutable|row-level security|Illegal status|cannot be/, sql);
    }
    // An MR of the Area reaches the row but the guard locks everything outside the profile tiers; an MR of another
    // Area matches no row at all (RLS: a silent 0-row no-op rather than an error).
    await assert.rejects(
      as("MR1", (c) => c.query("UPDATE public.doctors SET clinic_name = 'MR Hijack' WHERE id = $1", [a.id])),
      /Locked column\(s\) for the MR/,
    );
    const mrAttempt = await as("MR3", (c) => c.query("UPDATE public.doctors SET phone = '+919845000000' WHERE id = $1", [a.id]));
    assert.equal(mrAttempt.rowCount, 0, "RLS hides another Area's row from an MR's UPDATE");
    assert.equal((await owner<{ phone: string }>("SELECT phone FROM public.doctors WHERE id = $1", [a.id]))[0]!.phone, "+919845012345");
    const row = (await owner<{ full_name: string; latitude: number; code: string; total_visit_count: number }>("SELECT full_name, latitude, code, total_visit_count FROM public.doctors WHERE id = $1", [a.id]))[0]!;
    assert.deepEqual(row, { full_name: "Dr. Anil Sharma", latitude: 12.9716, code: a.code, total_visit_count: 0 });

    // Chemists: the same.
    const chem = docs.CHEM!;
    fails(await call("ASM1", "PATCH", `/api/chemists/${chem.id}`, { name: "Renamed Pharmacy" }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "PATCH", `/api/chemists/${chem.id}`, { latitude: 13 }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "PATCH", `/api/chemists/${chem.id}`, { linked_doctor_id: crypto.randomUUID() }), 404, "LINKED_DOCTOR_NOT_FOUND");
    const unlinked = ok(await call("ASM1", "PATCH", `/api/chemists/${chem.id}`, { linked_doctor_id: null, timings: "8am-10pm" })).chemist;
    assert.deepEqual([unlinked.linked_doctor, unlinked.timings, unlinked.name, unlinked.code], [null, "8am-10pm", "MedPlus Pharmacy", chem.code ?? unlinked.code]);
    const relinked = ok(await call("ASM1", "PATCH", `/api/chemists/${chem.id}`, { linked_doctor_id: a.id })).chemist;
    assert.equal(relinked.linked_doctor.id, a.id);
    assert.ok((await owner("SELECT 1 FROM public.entity_approval_logs WHERE chemist_id = $1 AND action = 'CHEMIST_RELINKED'", [chem.id])).length >= 1);

    // A pending MR submission may still be corrected by their ASM, including the name; not the pin.
    const f = await submitDoctor("MR1", "BLR_M2", { full_name: "Dr. Typo Name", clinic_name: "Typo Clinic" });
    const fixed = ok(await call("ASM1", "PATCH", `/api/doctors/${f.id}`, { full_name: "Dr. Correct Name", specialty: "ENT Specialist" })).doctor;
    assert.deepEqual([fixed.full_name, fixed.specialty, fixed.status, fixed.code], ["Dr. Correct Name", "ENT Specialist", "PENDING_APPROVAL", null]);
    fails(await call("ASM1", "PATCH", `/api/doctors/${f.id}`, { latitude: 13.2 }), 400, "VALIDATION_ERROR");
    docs.F = fixed;
    ok(await call("ASM1", "POST", `/api/approvals/doctor/${f.id}/reject`, { reason: "Duplicate of another record" }));

    // Audit trail of every step.
    const actions = (await owner<{ action: string }>("SELECT action::text FROM public.entity_approval_logs WHERE doctor_id = $1 ORDER BY created_at, id", [a.id])).map((l) => l.action);
    assert.deepEqual(actions, ["CREATED", "APPROVED", "EDITED"]);
  });

  it("5. Developer relocation CLI: moves an ACTIVE pin through app_admin only, with an audit entry", async () => {
    const a = docs.A!;
    const result = await relocateEntity(sessions, { type: "doctor", code: a.code, latitude: 12.9345, longitude: 77.6101, reason: "Clinic shifted to new building" });
    assert.deepEqual(result.previous, { latitude: 12.9716, longitude: 77.5946 });
    assert.deepEqual(result.next, { latitude: 12.9345, longitude: 77.6101 });

    const moved = ok(await call("ASM1", "GET", `/api/doctors/${a.id}`)).doctor;
    assert.deepEqual([moved.latitude, moved.longitude, moved.code, moved.full_name, moved.total_visit_count], [12.9345, 77.6101, a.code, "Dr. Anil Sharma", 0]);
    const log = (await owner<Json>("SELECT action::text, actor_user_id, previous_values, new_values, reason FROM public.entity_approval_logs WHERE doctor_id = $1 AND action = 'RELOCATED'", [a.id]))[0]!;
    assert.equal(log.actor_user_id, users.CEO!.id, "attributed to the CEO account");
    assert.deepEqual(log.previous_values, { latitude: 12.9716, longitude: 77.5946 });
    assert.equal(log.new_values.latitude, 12.9345);
    assert.equal(log.reason, "Clinic shifted to new building");

    await relocateEntity(sessions, { type: "chemist", code: docs.CHEM!.code ?? (await owner<{ code: string }>("SELECT code FROM public.chemists WHERE id = $1", [docs.CHEM!.id]))[0]!.code, latitude: 12.93, longitude: 77.61, reason: "Chemist re-surveyed", actorEmail: "ceo@dravya.test" });

    await assert.rejects(relocateEntity(sessions, { type: "doctor", code: "DHC26HCPA9998", latitude: 12.9, longitude: 77.6, reason: "does not exist" }), (e: unknown) => e instanceof RelocationError && e.code === "ENTITY_NOT_FOUND");
    await assert.rejects(relocateEntity(sessions, { type: "doctor", code: a.code, latitude: 12.9, longitude: 77.6, reason: "who is acting", actorEmail: "nobody@dravya.test" }), (e: unknown) => e instanceof RelocationError && e.code === "ACTOR_NOT_FOUND");
    ok(await call("ASM1", "PATCH", `/api/doctors/${a.id}/status`, { status: "INACTIVE", reason: "Retired from practice" }));
    await assert.rejects(relocateEntity(sessions, { type: "doctor", code: a.code, latitude: 12.9, longitude: 77.6, reason: "inactive pin" }), (e: unknown) => e instanceof RelocationError && e.code === "ENTITY_NOT_ACTIVE");
    ok(await call("CEO", "PATCH", `/api/doctors/${a.id}/status`, { status: "ACTIVE" }));

    assert.deepEqual(parseRelocateArgs(["--type", "chemist", "--code", "DHC26PHRA0001", "--lat", "12.5", "--lng", "77.5", "--reason", "pin was on the road"]), {
      type: "chemist", code: "DHC26PHRA0001", latitude: 12.5, longitude: 77.5, reason: "pin was on the road",
    });
    assert.throws(() => parseRelocateArgs(["--type", "doctor", "--code", "DHC26HCPA0001", "--lat", "91", "--lng", "77.5", "--reason", "bad latitude"]));
    assert.throws(() => parseRelocateArgs(["--type", "clinic", "--code", "DHC26HCPA0001", "--lat", "12", "--lng", "77.5", "--reason", "bad type"]));
    assert.throws(() => parseRelocateArgs(["--type", "doctor", "--code", "DHC26HCPA0001", "--lat", "12", "--lng", "77.5"]));
  });

  it("6. Duplicates are refused database-wide (even against rows RLS hides); rejected rows free the slot; chains are fine", async () => {
    const a = docs.A!;
    // Same normalized name + registration number in the same Micro-Area, however it is typed.
    fails(await call("MR1", "POST", "/api/doctors", doctorBody("BLR_M1", { full_name: "dr  anil SHARMA", medical_reg_number: "kmc 12345" })), 409, "DUPLICATE_DOCTOR_IN_MICRO_AREA");
    fails(await call("MR1", "POST", "/api/doctors", doctorBody("BLR_M1", { full_name: "Anil Sharma", date_of_birth: "1975-03-02" })), 409, "DUPLICATE_DOCTOR_IN_MICRO_AREA");
    fails(await call("MR1", "POST", "/api/doctors", doctorBody("BLR_M1", { full_name: "Dr Anil Sharma", clinic_name: "SHARMA   heart clinic!" })), 409, "DUPLICATE_DOCTOR_IN_MICRO_AREA");
    // Same doctor name at a different clinic without identifiers is allowed.
    const other = await submitDoctor("MR1", "BLR_M1", { full_name: "Dr. Anil Sharma", clinic_name: "Other Clinic" });
    ok(await call("ASM1", "POST", `/api/approvals/doctor/${other.id}/reject`, { reason: "Not verified" }));

    // The duplicate guard sees rows the caller cannot: ASM1's pending doctor is invisible to MR1.
    const hidden = await submitDoctor("ASM1", "BLR_M2", { full_name: "Dr. Hidden Pending", clinic_name: "Hidden Clinic" });
    fails(await call("MR1", "GET", `/api/doctors/${hidden.id}`), 404, "DOCTOR_NOT_FOUND");
    fails(await call("MR1", "POST", "/api/doctors", doctorBody("BLR_M2", { full_name: "Dr Hidden Pending", clinic_name: "hidden clinic" })), 409, "DUPLICATE_DOCTOR_IN_MICRO_AREA");
    ok(await call("RBM1", "POST", `/api/approvals/doctor/${hidden.id}/approve`, {}));

    // A rejected submission can be filed again.
    const retry = await submitDoctor("MR1", "BLR_M1", { full_name: "Dr. Rejected Person", clinic_name: "Reject Clinic" });
    assert.equal(retry.status, "PENDING_APPROVAL");
    assert.notEqual(retry.id, docs.B!.id);

    // MR2 has no territory: the Micro-Area does not exist for them.
    fails(await call("MR2", "POST", "/api/doctors", doctorBody("BLR_M1", { full_name: "Dr. Outsider" })), 404, "MICRO_AREA_NOT_FOUND");
    fails(await call("MR1", "POST", "/api/doctors", doctorBody("HYD_M1", { full_name: "Dr. Wrong City" })), 404, "MICRO_AREA_NOT_FOUND");
    fails(await call("ASM1", "POST", "/api/doctors", doctorBody("MYS_M1", { full_name: "Dr. Other Zone" })), 404, "MICRO_AREA_NOT_FOUND");

    // Chemists: one name per Micro-Area, chains across Micro-Areas, licence numbers are globally unique.
    fails(await call("MR1", "POST", "/api/chemists", chemistBody("BLR_M1", { name: "medplus  PHARMACY" })), 409, "DUPLICATE_CHEMIST_IN_MICRO_AREA");
    const chain = await submitChemist("ASM1", "BLR_M2", { name: "MedPlus Pharmacy", drug_license_number: "KL-888" });
    assert.equal(chain.status, "PENDING_APPROVAL");
    fails(await call("ASM1", "POST", "/api/chemists", chemistBody("BLR_M2", { name: "Another Shop", drug_license_number: "kl-888" })), 409, "DUPLICATE_DRUG_LICENSE");
    fails(await call("MR1", "POST", "/api/chemists", chemistBody("BLR_M1", { name: "Another Shop", drug_license_number: "KL-777" })), 409, "DUPLICATE_DRUG_LICENSE");
    assert.equal(a.status, "ACTIVE");
  });

  it("7. Same-RBM multi-clinic matching: privacy-safe ASM alerts, RBM review, hidden link, other RBMs never match", async () => {
    const a = docs.A!;
    // Same doctor in another RBM1 Region (Mysore): NAME + REG.
    const m = await submitDoctor("MR3", "MYS_M1", { full_name: "Anil Sharma", clinic_name: "City Care", medical_reg_number: "KMC/12345", date_of_birth: "1980-12-01" });
    docs.M = m;
    // Same doctor in a different RBM's Region (Hyderabad): never matched.
    await submitDoctor("MR4", "HYD_M1", { full_name: "Dr. Anil Sharma", clinic_name: "Hyd Clinic", medical_reg_number: "KMC-12345" });

    const reviews = ok(await call("RBM1", "GET", "/api/doctor-matches"));
    assert.equal(reviews.items.length, 1);
    const review = reviews.items[0];
    assert.equal(review.status, "PENDING");
    assert.equal(review.match_criteria, "NAME_REG");
    assert.deepEqual([review.doctor_a.id, review.doctor_b.id].sort(), [a.id, m.id].sort());
    assert.equal("identity_group_id" in review.doctor_a, false);
    assert.equal((await notes("RBM1", "DOCTOR_MATCH_REVIEW")).length, 1);

    // Each ASM is told only about their own doctor, with no cross-territory detail.
    const alertA = (await notes("ASM1", "DOCTOR_MATCH_ASM_ALERT"))[0]!;
    const alertM = (await notes("ASM2", "DOCTOR_MATCH_ASM_ALERT"))[0]!;
    assert.deepEqual(alertA.metadata.doctor_ids, [a.id]);
    assert.deepEqual(alertM.metadata.doctor_ids, [m.id]);
    assert.equal(alertA.body, "Possible same doctor found at another clinic — please contact RBM");
    assert.ok(!JSON.stringify(alertA).includes(m.id) && !JSON.stringify(alertA).includes("City Care"));
    assert.ok(!JSON.stringify(alertM).includes(a.id) && !JSON.stringify(alertM).includes("Sharma Heart Clinic"));
    assert.equal((await notes("ASM3", "DOCTOR_MATCH_ASM_ALERT")).length, 0);
    assert.equal(ok(await call("RBM2", "GET", "/api/doctor-matches")).items.length, 0, "RBM-2 has no matches");
    assert.equal(ok(await call("SM", "GET", "/api/doctor-matches")).items.length, 1, "Senior Manager reads their subtree");
    assert.equal(ok(await call("CEO", "GET", "/api/doctor-matches?status=PENDING")).items.length, 1);

    // Only the owning RBM decides.
    fails(await call("RBM2", "POST", `/api/doctor-matches/${review.id}/decide`, { decision: "CONFIRMED_SAME" }), 404, "MATCH_NOT_FOUND");
    fails(await call("SM", "POST", `/api/doctor-matches/${review.id}/decide`, { decision: "CONFIRMED_SAME" }), 403, "FORBIDDEN");
    fails(await call("ASM1", "POST", `/api/doctor-matches/${review.id}/decide`, { decision: "CONFIRMED_SAME" }), 403, "FORBIDDEN");
    fails(await call("RBM1", "POST", `/api/doctor-matches/${review.id}/decide`, { decision: "MAYBE" }), 400, "VALIDATION_ERROR");
    const decided = ok(await call("RBM1", "POST", `/api/doctor-matches/${review.id}/decide`, { decision: "CONFIRMED_SAME" })).review;
    assert.equal(decided.status, "CONFIRMED_SAME");
    assert.equal(decided.decided_by, users.RBM1!.id);
    fails(await call("RBM1", "POST", `/api/doctor-matches/${review.id}/decide`, { decision: "NOT_SAME" }), 409, "MATCH_ALREADY_DECIDED");

    // Both clinic records stay separate; they merely share a hidden group id nobody on the request path can read.
    const grouped = await owner<{ id: string; identity_group_id: string | null }>("SELECT id, identity_group_id FROM public.doctors WHERE normalized_name = 'anil sharma' AND status::text <> 'REJECTED' ORDER BY created_at");
    assert.equal(grouped.length, 3, "Bengaluru, Mysore and Hyderabad (the rejected look-alike from scenario 6 is excluded)");
    const group = grouped.find((g) => g.id === a.id)!.identity_group_id;
    assert.ok(group);
    assert.equal(grouped.find((g) => g.id === m.id)!.identity_group_id, group);
    assert.equal(grouped.filter((g) => g.identity_group_id === null).length, 1, "the Hyderabad doctor is not linked");
    assert.notEqual(ok(await call("CEO", "GET", `/api/doctors/${m.id}`)).doctor.id, ok(await call("CEO", "GET", `/api/doctors/${a.id}`)).doctor.id);

    // DOB-only match, decided "not the same person".
    const g1 = await submitDoctor("MR1", "BLR_M2", { full_name: "Dr. Meera Rao", clinic_name: "Rao Clinic", date_of_birth: "1980-01-01" });
    await submitDoctor("MR3", "MYS_M1", { full_name: "Meera Rao", clinic_name: "Mysore Rao", date_of_birth: "1980-01-01" });
    const pending = ok(await call("RBM1", "GET", "/api/doctor-matches?status=PENDING")).items as Json[];
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.match_criteria, "NAME_DOB");
    ok(await call("RBM1", "POST", `/api/doctor-matches/${pending[0]!.id}/decide`, { decision: "NOT_SAME" }));
    assert.equal(ok(await call("RBM1", "GET", "/api/doctor-matches?status=NOT_SAME")).items.length, 1);
    assert.equal((await owner("SELECT 1 FROM public.doctors WHERE id = $1 AND identity_group_id IS NOT NULL", [g1.id])).length, 0);

    // Adding a registration number later re-runs the matcher (edit-time trigger), then approval does too.
    const early = await submitDoctor("MR3", "MYS_M1", { full_name: "Dr. Ravi Kumar", clinic_name: "Kumar Clinic", medical_reg_number: "RK-1" });
    const late = await submitDoctor("MR1", "BLR_M1", { full_name: "Dr. Ravi Kumar", clinic_name: "Ravi Clinic" });
    assert.equal(ok(await call("RBM1", "GET", "/api/doctor-matches?status=PENDING")).items.length, 0, "no identifiers yet, no match");
    ok(await call("ASM1", "PATCH", `/api/doctors/${late.id}`, { medical_reg_number: "RK1" }));
    const afterEdit = ok(await call("RBM1", "GET", "/api/doctor-matches?status=PENDING")).items as Json[];
    assert.equal(afterEdit.length, 1);
    assert.deepEqual([afterEdit[0]!.doctor_a.id, afterEdit[0]!.doctor_b.id].sort(), [early.id, late.id].sort());
    assert.equal(ok(await call("RBM1", "GET", "/api/doctor-matches?limit=1")).next_cursor !== null, true, "match list is cursor-paginated");

    // Rejected submissions never match anything.
    const rej = await submitDoctor("MR1", "BLR_M2", { full_name: "Dr. Lost Cause", clinic_name: "Lost Clinic", medical_reg_number: "LC-9" });
    ok(await call("ASM1", "POST", `/api/approvals/doctor/${rej.id}/reject`, { reason: "Invalid registration" }));
    await submitDoctor("MR3", "MYS_M1", { full_name: "Dr. Lost Cause", clinic_name: "Lost Mysore", medical_reg_number: "LC-9" });
    assert.equal(ok(await call("RBM1", "GET", "/api/doctor-matches?status=PENDING")).items.length, 1, "unchanged: the rejected row is ignored");
  });

  it("8. In-app notifications: own rows only, cursor pagination, idempotent read, read-all, no client writes", async () => {
    const all = ok(await call("MR1", "GET", "/api/notifications?limit=100"));
    assert.ok(all.unread_count >= 3);
    assert.equal(all.items.every((n: Json) => n.read_at === null), true);
    assert.deepEqual(Object.keys(all.items[0]).sort(), ["body", "created_at", "id", "metadata", "read_at", "title", "type"]);
    assert.equal(all.items.every((n: Json) => JSON.stringify(n).includes(users.ASM1!.id) === false), true);

    const firstPage = ok(await call("MR1", "GET", "/api/notifications?limit=2"));
    assert.equal(firstPage.items.length, 2);
    assert.ok(firstPage.next_cursor);
    const secondPage = ok(await call("MR1", "GET", `/api/notifications?limit=2&cursor=${firstPage.next_cursor}`));
    assert.ok(secondPage.items.every((n: Json) => !firstPage.items.some((m: Json) => m.id === n.id)));

    const target = all.items[0];
    const read = ok(await call("MR1", "PATCH", `/api/notifications/${target.id}/read`, {})).notification;
    assert.ok(read.read_at);
    const again = ok(await call("MR1", "PATCH", `/api/notifications/${target.id}/read`)).notification;
    assert.equal(new Date(again.read_at).getTime(), new Date(read.read_at).getTime(), "marking twice keeps the first read time");
    assert.equal(ok(await call("MR1", "GET", "/api/notifications?unread=true&limit=100")).items.length, all.unread_count - 1);
    assert.equal(ok(await call("MR1", "GET", "/api/notifications?unread=false&limit=100")).items.length, 1);

    // Somebody else's notification is indistinguishable from a missing one.
    fails(await call("ASM1", "PATCH", `/api/notifications/${all.items[1].id}/read`, {}), 404, "NOTIFICATION_NOT_FOUND");
    fails(await call("MR1", "PATCH", `/api/notifications/${crypto.randomUUID()}/read`, {}), 404, "NOTIFICATION_NOT_FOUND");
    fails(await call("MR1", "PATCH", `/api/notifications/${target.id}/read`, { read_at: null }), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "GET", "/api/notifications?search=x"), 400, "VALIDATION_ERROR");
    assert.equal((await owner("SELECT 1 FROM public.notifications WHERE id = $1 AND read_at IS NULL", [all.items[1].id])).length, 1, "ASM1's probe changed nothing");

    const swept = ok(await call("MR1", "POST", "/api/notifications/read-all", {}));
    assert.equal(swept.updated, all.unread_count - 1);
    assert.equal(ok(await call("MR1", "GET", "/api/notifications")).unread_count, 0);
    assert.equal(ok(await call("MR1", "POST", "/api/notifications/read-all", {})).updated, 0);
    assert.ok(ok(await call("ASM1", "GET", "/api/notifications")).unread_count > 0, "other users are unaffected");
    fails(await call("MR1", "POST", "/api/notifications", { title: "forged" }), 404, "NOT_FOUND");
  });

  it("9. Status toggle, visibility scoping and DTO hygiene", async () => {
    const a = docs.A!;
    fails(await call("ASM1", "PATCH", `/api/doctors/${a.id}/status`, { status: "INACTIVE" }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "PATCH", `/api/doctors/${a.id}/status`, { status: "ACTIVE", reason: "x" }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "PATCH", `/api/doctors/${a.id}/status`, { status: "ACTIVE", reason: "no change" }), 409, "STATUS_UNCHANGED");
    fails(await call("MR1", "PATCH", `/api/doctors/${a.id}/status`, { status: "INACTIVE", reason: "mr tries" }), 403, "FORBIDDEN");
    fails(await call("RBM1", "PATCH", `/api/doctors/${a.id}/status`, { status: "INACTIVE", reason: "rbm tries" }), 403, "FORBIDDEN");
    fails(await call("ASM3", "PATCH", `/api/doctors/${a.id}/status`, { status: "INACTIVE", reason: "wrong zone" }), 404, "DOCTOR_NOT_FOUND");

    const off = ok(await call("ASM1", "PATCH", `/api/doctors/${a.id}/status`, { status: "INACTIVE", reason: "Retired from practice" })).doctor;
    assert.deepEqual([off.status, off.code], ["INACTIVE", a.code], "the code outlives deactivation");
    const on = ok(await call("CEO", "PATCH", `/api/doctors/${a.id}/status`, { status: "ACTIVE" })).doctor;
    assert.deepEqual([on.status, on.code], ["ACTIVE", a.code]);
    const pendingDoctor = (await owner<{ id: string }>("SELECT id FROM public.doctors WHERE status = 'PENDING_APPROVAL' AND micro_area_id = $1 LIMIT 1", [ids.BLR_M1]))[0]!;
    fails(await call("ASM1", "PATCH", `/api/doctors/${pendingDoctor.id}/status`, { status: "INACTIVE", reason: "still pending" }), 409, "INVALID_STATUS_TRANSITION");
    fails(await call("ASM1", "PATCH", `/api/chemists/${docs.CHEM!.id}/status`, { status: "ACTIVE", reason: "no change" }), 409, "STATUS_UNCHANGED");
    assert.equal(ok(await call("ASM1", "PATCH", `/api/chemists/${docs.CHEM!.id}/status`, { status: "INACTIVE", reason: "Shop closed" })).chemist.status, "INACTIVE");
    assert.equal(ok(await call("CEO", "PATCH", `/api/chemists/${docs.CHEM!.id}/status`, { status: "ACTIVE" })).chemist.status, "ACTIVE");
    // Scenario 5 toggled it twice (INACTIVE, ACTIVE) and this scenario twice more: every change is logged.
    assert.equal((await owner("SELECT 1 FROM public.entity_approval_logs WHERE doctor_id = $1 AND action = 'STATUS_CHANGED'", [a.id])).length, 4);

    // Visibility is territory-scoped: MR2 (unassigned) sees nothing, ASM3 sees only Hyderabad.
    assert.equal(ok(await call("MR2", "GET", "/api/doctors")).items.length, 0);
    fails(await call("MR2", "GET", `/api/doctors/${a.id}`), 404, "DOCTOR_NOT_FOUND");
    fails(await call("MR4", "GET", `/api/chemists/${docs.CHEM!.id}`), 404, "CHEMIST_NOT_FOUND");
    const hyd = ok(await call("ASM3", "GET", "/api/doctors?limit=100")).items as Json[];
    assert.ok(hyd.length >= 1 && hyd.every((d) => d.territory.region.code === "HYD"));
    const all = ok(await call("CEO", "GET", "/api/doctors?limit=100")).items as Json[];
    assert.ok(all.length > hyd.length);
    assert.ok(all.every((d) => !("identity_group_id" in d) && !("normalized_name" in d) && !("created_by" in d)));

    // Keyset pagination covers every row exactly once.
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Json = ok(await call("CEO", "GET", `/api/doctors?limit=3${cursor ? `&cursor=${cursor}` : ""}`));
      seen.push(...page.items.map((d: Json) => d.id));
      cursor = page.next_cursor;
    } while (cursor);
    assert.equal(new Set(seen).size, seen.length);
    assert.deepEqual([...seen].sort(), all.map((d) => d.id).sort());

    // Server-side search by name or code, and filters.
    assert.ok((ok(await call("CEO", "GET", "/api/doctors?q=sharma")).items as Json[]).every((d) => /sharma/i.test(d.full_name)));
    assert.deepEqual((ok(await call("CEO", "GET", `/api/doctors?q=${a.code}`)).items as Json[]).map((d) => d.id), [a.id]);
    assert.equal((ok(await call("CEO", "GET", "/api/doctors?q=%25")).items as Json[]).length, 0, "LIKE wildcards are literal");
    assert.ok((ok(await call("CEO", "GET", "/api/doctors?status=PENDING_APPROVAL")).items as Json[]).every((d) => d.status === "PENDING_APPROVAL" && d.code === null));
    assert.ok((ok(await call("CEO", "GET", "/api/doctors?status=ACTIVE")).items as Json[]).every((d) => /^DHC/.test(d.code)));
    assert.ok((ok(await call("CEO", "GET", `/api/doctors?areaId=${ids.HYD_A1}`)).items as Json[]).every((d) => d.territory.area.id === ids.HYD_A1));
    assert.ok((ok(await call("CEO", "GET", `/api/chemists?microAreaId=${ids.BLR_M1}`)).items as Json[]).every((c) => c.territory.micro_area.id === ids.BLR_M1));
    assert.equal((ok(await call("CEO", "GET", "/api/chemists?limit=1")).items as Json[]).length, 1);
    assert.ok((await owner("SELECT 1 FROM public.doctors WHERE code IS NULL AND status::text IN ('ACTIVE', 'INACTIVE')")).length === 0, "every approved row has a code");
    assert.ok((await owner("SELECT 1 FROM public.doctors WHERE code IS NOT NULL AND status::text NOT IN ('ACTIVE', 'INACTIVE')")).length === 0, "no other row has one");
  });

  it("10. Monthly zone-count report and the month-end notification job", async () => {
    const approvedDoctors = Number((await owner<{ n: string }>("SELECT count(*) AS n FROM public.doctors WHERE approved_at IS NOT NULL"))[0]!.n);
    const approvedChemists = Number((await owner<{ n: string }>("SELECT count(*) AS n FROM public.chemists WHERE approved_at IS NOT NULL"))[0]!.n);
    assert.ok(approvedDoctors >= 5 && approvedChemists >= 3);

    const current = ok(await call("CEO", "GET", "/api/reports/monthly-entity-additions"));
    assert.match(current.month, /^\d{4}-\d{2}$/);
    assert.deepEqual(current.totals, { new_doctors_count: approvedDoctors, new_chemists_count: approvedChemists });
    const blr = current.zones.find((z: Json) => z.region_name === "Bengaluru");
    assert.equal(blr.zone_name, "ZONE 1");
    assert.ok(blr.new_doctors_count >= 4 && blr.new_chemists_count >= 2);
    assert.deepEqual(current.zones.map((z: Json) => z.region_name), ["Bengaluru", "Hyderabad", "Mysore"], "every zone is listed, sorted by region");
    assert.deepEqual(ok(await call("SM", "GET", `/api/reports/monthly-entity-additions?month=${current.month}`)).totals, current.totals);
    assert.deepEqual(ok(await call("CEO", "GET", "/api/reports/monthly-entity-additions?month=2020-01")).totals, { new_doctors_count: 0, new_chemists_count: 0 });

    fails(await call("CEO", "GET", "/api/reports/monthly-entity-additions?month=2026-13"), 400, "VALIDATION_ERROR");
    fails(await call("CEO", "GET", "/api/reports/monthly-entity-additions?month=2026-1"), 400, "VALIDATION_ERROR");
    fails(await call("CEO", "GET", "/api/reports/monthly-entity-additions?zone=1"), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "GET", "/api/reports/monthly-entity-additions"), 403, "FORBIDDEN");
    fails(await call("MR1", "GET", "/api/reports/monthly-entity-additions"), 403, "FORBIDDEN");

    // "Added in January" is decided in Asia/Kolkata: 2025-12-31T19:00Z is already 1 January 00:30 IST.
    await owner("UPDATE public.doctors SET approved_at = '2026-01-15T10:00:00+05:30' WHERE id = $1", [docs.A!.id]);
    await owner("UPDATE public.doctors SET approved_at = '2025-12-31T19:00:00Z' WHERE id = $1", [docs.D!.id]);
    // 2026-01-31T18:30:00Z is exactly 00:00 IST on 1 February: the month's end is exclusive.
    await owner("UPDATE public.doctors SET approved_at = '2026-01-31T18:30:00Z' WHERE id = $1", [docs.C!.id]);
    const january = ok(await call("CEO", "GET", "/api/reports/monthly-entity-additions?month=2026-01"));
    assert.equal(january.totals.new_doctors_count, 2, "A (15 Jan) and D (00:30 IST on 1 Jan) count; C (00:00 IST on 1 Feb) does not");
    assert.equal(ok(await call("CEO", "GET", "/api/reports/monthly-entity-additions?month=2025-12")).totals.new_doctors_count, 0);
    assert.equal(ok(await call("CEO", "GET", "/api/reports/monthly-entity-additions?month=2026-02")).totals.new_doctors_count, 1);
    assert.equal(january.zones.find((z: Json) => z.region_name === "Bengaluru").new_doctors_count, 2);

    // Month-end job: CEO and Senior Managers, scoped counts, idempotent.
    const first = await notifyMonthlyEntityAdditions(sessions, "2026-01");
    assert.deepEqual(first, { month: "2026-01", notified: 3 });
    assert.deepEqual(await notifyMonthlyEntityAdditions(sessions, "2026-01"), { month: "2026-01", notified: 0 }, "a retried job never double-notifies");
    const ceoNote = (await notes("CEO", "MONTHLY_ENTITY_ADDITIONS"))[0]!;
    assert.deepEqual([ceoNote.metadata.month, ceoNote.metadata.new_doctors_count], ["2026-01", 2]);
    assert.equal((await notes("SM", "MONTHLY_ENTITY_ADDITIONS"))[0]!.metadata.new_doctors_count, 2);
    assert.equal((await notes("SM2", "MONTHLY_ENTITY_ADDITIONS"))[0]!.metadata.new_doctors_count, 0, "a Senior Manager with no Regions sees zero");
    assert.equal((await notes("RBM1", "MONTHLY_ENTITY_ADDITIONS")).length, 0);
    assert.equal((await notifyMonthlyEntityAdditions(sessions, "2026-02")).notified, 3);
  });

  it("11. Chemist customer lifecycle: NEW by default; the ASM approves as EXISTING or flips NEW -> EXISTING once; the date is server-stamped", async () => {
    const first = await submitChemist("MR1", "BLR_M1", { name: "Lifecycle Pharmacy One" });
    assert.deepEqual([first.customer_status, first.converted_to_existing_at], ["NEW", null]);
    // Add Chemist Section 1 declares NEW / EXISTING (0014): persisted as sent, the conversion date is server-stamped.
    const declared = await submitChemist("MR1", "BLR_M1", { name: "Lifecycle Declared Existing", customer_status: "EXISTING" });
    assert.equal(declared.customer_status, "EXISTING");
    assert.ok(declared.converted_to_existing_at, "the database stamps the conversion date");
    fails(await call("MR1", "POST", "/api/chemists", chemistBody("BLR_M1", { name: "Lifecycle Hand Stamp", converted_to_existing_at: "2026-01-01T00:00:00Z" })), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "POST", "/api/chemists", chemistBody("BLR_M1", { name: "Lifecycle Bad Status", customer_status: "LOYAL" })), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "PATCH", `/api/chemists/${first.id}`, { customer_status: "EXISTING" }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "PATCH", `/api/chemists/${first.id}`, { converted_to_existing_at: "2026-01-01T00:00:00Z" }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "PATCH", `/api/chemists/${first.id}`, { customer_status: "LOYAL" }), 400, "VALIDATION_ERROR");

    // customer_status is chemist-only on the approval endpoint.
    const pendingDoctor = await submitDoctor("MR1", "BLR_M1", { full_name: "Dr. Lifecycle Check", clinic_name: "Lifecycle Clinic" });
    fails(await call("ASM1", "POST", `/api/approvals/doctor/${pendingDoctor.id}/approve`, { customer_status: "EXISTING" }), 400, "CUSTOMER_STATUS_CHEMIST_ONLY");

    // The ASM approves it as an EXISTING customer: the conversion date is stamped by the database.
    ok(await call("ASM1", "POST", `/api/approvals/chemist/${first.id}/approve`, { customer_status: "EXISTING" }));
    const approved = ok(await call("ASM1", "GET", `/api/chemists/${first.id}`)).chemist;
    assert.equal(approved.status, "ACTIVE");
    assert.equal(approved.customer_status, "EXISTING");
    assert.ok(approved.converted_to_existing_at, "converted_to_existing_at is stamped");

    // A NEW chemist is flipped to EXISTING later (one-way), without tripping chemists_guard_update.
    const second = await submitChemist("MR1", "BLR_M1", { name: "Lifecycle Pharmacy Two" });
    ok(await call("ASM1", "POST", `/api/approvals/chemist/${second.id}/approve`, {}));
    const active = ok(await call("ASM1", "GET", `/api/chemists/${second.id}`)).chemist;
    assert.deepEqual([active.status, active.customer_status, active.converted_to_existing_at], ["ACTIVE", "NEW", null]);
    const flipped = ok(await call("ASM1", "PATCH", `/api/chemists/${second.id}`, { customer_status: "EXISTING" })).chemist;
    assert.equal(flipped.customer_status, "EXISTING");
    assert.ok(flipped.converted_to_existing_at);

    // The database refuses the reverse, a hand-set stamp, and anyone but the ASM.
    await assert.rejects(as("ASM1", (c) => c.query("UPDATE public.chemists SET customer_status = 'NEW' WHERE id = $1", [second.id])), /CUSTOMER_STATUS_ASM_ONE_WAY/);
    await assert.rejects(as("ASM1", (c) => c.query("UPDATE public.chemists SET converted_to_existing_at = now() WHERE id = $1", [second.id])), /permission denied/);
    const third = await submitChemist("MR1", "BLR_M1", { name: "Lifecycle Pharmacy Three" });
    await assert.rejects(as("ASM1", (c) => c.query("UPDATE public.chemists SET status = 'PIN_REDROP_REQUIRED', rejection_reason = 'Move the pin', customer_status = 'EXISTING' WHERE id = $1", [third.id])), /CUSTOMER_STATUS_ONLY_ON_EDIT_OR_APPROVAL/);
    assert.equal((await owner<{ customer_status: string }>("SELECT customer_status FROM public.chemists WHERE id = $1", [second.id]))[0]!.customer_status, "EXISTING");
  });});
