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
import { createSessions } from "../src/db/session.ts";
import { createTestDatabase, type TestDatabase } from "./support/pglite.ts";

/* Parsed HTTP bodies are asserted field by field; typing every response shape would only add noise. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Res = { status: number; body: any };
type Json = Record<string, any>;
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * Step 3A: territory management over real Express HTTP, against an in-memory PGlite database. Nothing
 * here can reach Supabase. One scenario runs top to bottom, so each test builds on the previous state.
 */
describe("territory API: regions, areas, zones, micro-areas, MR assignment, splits (HTTP + PGlite)", () => {
  let database: TestDatabase;
  let server: Server;
  let port: number;
  const jwt = createJwtService("t".repeat(64));
  const users: Record<string, { id: string; role: Role }> = {};
  const ids: Record<string, string> = {};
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

  const addUser = async (key: string, role: Role, manager: string | null) => {
    phone += 1;
    const [row] = await owner<{ id: string }>(
      `INSERT INTO public.users (full_name, email, phone, role, manager_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, false) RETURNING id`,
      [key, `${key.toLowerCase()}@dravya.test`, `+91983000${String(phone).padStart(4, "0")}`, role, manager ? users[manager]!.id : null, await hashPassword("TerritoryApi123")],
    );
    users[key] = { id: row!.id, role };
  };

  const entityVersions = () =>
    owner<{ id: string; xmin: string }>(
      "SELECT id, xmin::text FROM public.doctors UNION ALL SELECT id, xmin::text FROM public.chemists ORDER BY id",
    );

  before(async () => {
    database = await createTestDatabase();
    const sessions = createSessions({ request: database.db, admin: database.db });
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
    await addUser("RBM3", "RBM", "SM2");
    await addUser("ASM1", "ASM", "RBM1");
    await addUser("ASM2", "ASM", "RBM1");
    await addUser("ASM_OTHER", "ASM", "RBM2");
    await addUser("MR1", "MR", "ASM1");
    await addUser("MR2", "MR", "ASM1");
    await addUser("MR3", "MR", "ASM2");

    const [ka] = await owner<{ id: string }>(
      "INSERT INTO public.states (code, name, senior_manager_user_id) VALUES ('KA', 'Karnataka', $1) RETURNING id",
      [users.SM!.id],
    );
    for (const [code, name] of [["BLR", "Bengaluru"], ["MYS", "Mysore"], ["TUM", "Tumkur"]] as const) {
      const [city] = await owner<{ id: string }>(
        "INSERT INTO public.cities (state_id, code, name) VALUES ($1, $2, $3) RETURNING id",
        [ka!.id, code, name],
      );
      ids[code] = city!.id;
    }
  });

  after(async () => {
    server?.close();
    await database?.close();
  });

  it("is default-deny: no token is 401, and every route enforces its role allow-list", async () => {
    fails(await call(null, "GET", "/api/geography/states"), 401, "UNAUTHORIZED");
    fails(await call("MR1", "GET", "/api/zones"), 403, "FORBIDDEN");
    fails(await call("ASM1", "PUT", `/api/regions/${ids.BLR}/rbm`, { rbm_id: users.RBM1!.id }), 403, "FORBIDDEN");
    fails(await call("CEO", "POST", `/api/regions/${ids.BLR}/zones`, {}), 403, "FORBIDDEN");
    fails(await call("CEO", "POST", "/api/territory-splits", {}), 403, "FORBIDDEN");
    const error = fails(await call("SM", "PUT", `/api/regions/${ids.BLR}/rbm`, { rbm_id: users.RBM1!.id, role: "CEO" }), 400, "VALIDATION_ERROR");
    assert.ok(error.details.length > 0, "unknown keys are rejected");
  });

  it("1. SM assigns Bengaluru + Mysore to RBM-1: ZONE 1 appears in both; replacing an RBM needs reassign:true", async () => {
    for (const city of ["BLR", "MYS"]) {
      const body = ok(await call("SM", "PUT", `/api/regions/${ids[city]}/rbm`, { rbm_id: users.RBM1!.id }));
      assert.equal(body.starter_zone_created, true);
      assert.equal(body.region.rbm.id, users.RBM1!.id);
    }
    // Same RBM again: idempotent, no second ZONE 1.
    const again = ok(await call("SM", "PUT", `/api/regions/${ids.BLR}/rbm`, { rbm_id: users.RBM1!.id }));
    assert.deepEqual([again.changed, again.starter_zone_created], [false, false]);

    const zones = ok(await call("RBM1", "GET", "/api/zones"));
    assert.deepEqual(zones.items.map((z: Json) => [z.region.code, z.name, z.asm]).sort(), [["BLR", "ZONE 1", null], ["MYS", "ZONE 1", null]]);
    ids.BLR_Z1 = zones.items.find((z: Json) => z.region.code === "BLR").id;
    ids.MYS_Z1 = zones.items.find((z: Json) => z.region.code === "MYS").id;

    // PUT never silently takes a Region from its RBM: 409, naming who holds it.
    const taken = fails(await call("SM", "PUT", `/api/regions/${ids.BLR}/rbm`, { rbm_id: users.RBM2!.id }), 409, "REGION_ALREADY_ASSIGNED");
    assert.equal(taken.details.current_rbm_id, users.RBM1!.id);
    assert.equal(ok(await call("SM", "GET", "/api/geography/cities")).items.find((c: Json) => c.code === "BLR").rbm.id, users.RBM1!.id);

    // Explicit reassignment works, and ASMs outside the new RBM's team are cleared from the Zones.
    ok(await call("SM", "PUT", `/api/regions/${ids.TUM}/rbm`, { rbm_id: users.RBM1!.id }));
    const tumZone = ok(await call("RBM1", "GET", `/api/zones?cityId=${ids.TUM}`)).items[0];
    ok(await call("RBM1", "PATCH", `/api/zones/${tumZone.id}/asm`, { asm_id: users.ASM1!.id }));
    const moved = ok(await call("SM", "PUT", `/api/regions/${ids.TUM}/rbm`, { rbm_id: users.RBM2!.id, reassign: true }));
    assert.deepEqual([moved.changed, moved.zones_unassigned, moved.starter_zone_created], [true, 1, false]);
    assert.equal(ok(await call("RBM2", "GET", "/api/zones")).items[0].asm, null);
    assert.equal(ok(await call("RBM1", "GET", "/api/geography/cities")).items.some((c: Json) => c.code === "TUM"), false, "RBM-1 lost Tumkur");

    // Who may assign whom.
    fails(await call("SM", "PUT", `/api/regions/${ids.TUM}/rbm`, { rbm_id: users.RBM3!.id, reassign: true }), 403, "RBM_NOT_DIRECT_REPORT");
    ok(await call("CEO", "PUT", `/api/regions/${ids.TUM}/rbm`, { rbm_id: users.RBM3!.id, reassign: true }));
    fails(await call("CEO", "PUT", `/api/regions/${ids.TUM}/rbm`, { rbm_id: users.ASM1!.id, reassign: true }), 400, "NOT_AN_ACTIVE_RBM");
    fails(await call("SM", "DELETE", `/api/regions/${ids.TUM}/rbm`), 403, "RBM_NOT_DIRECT_REPORT");
    ok(await call("CEO", "DELETE", `/api/regions/${ids.TUM}/rbm`));
    assert.equal(ok(await call("CEO", "GET", "/api/geography/cities")).items.find((c: Json) => c.code === "TUM").rbm, null);
    fails(await call("CEO", "DELETE", `/api/regions/${ids.TUM}/rbm`), 404, "REGION_HAS_NO_RBM");

    const states = ok(await call("RBM1", "GET", "/api/geography/states"));
    assert.deepEqual(states.items.map((s: Json) => s.code), ["KA"]);
  });

  it("2. CEO/SM create master Areas with collision-safe codes; RBM, ASM and MR get 403", async () => {
    const jay = ok(await call("CEO", "POST", `/api/regions/${ids.BLR}/areas`, { name: "Jayanagar" }), 201);
    assert.equal(jay.area.code, "BLR-JAY-01");
    assert.equal(jay.area.zone_id, null, "new Areas wait in the Region tray");
    ids.JAY = jay.area.id;

    // Jayamahal would also be BLR-JAY-xx: refused until the manager picks a distinct short code.
    const clash = fails(await call("SM", "POST", `/api/regions/${ids.BLR}/areas`, { name: "Jayamahal" }), 409, "AREA_CODE_PREFIX_TAKEN");
    assert.deepEqual(clash.details.conflicting_area, { id: ids.JAY, code: "BLR-JAY-01", name: "Jayanagar" });
    const jym = ok(await call("SM", "POST", `/api/regions/${ids.BLR}/areas`, { name: "Jayamahal", short_code: "jym" }), 201);
    assert.equal(jym.area.code, "BLR-JYM-01");
    ids.JYM = jym.area.id;

    // Only the SAME base name auto-increments (spacing and case are ignored).
    const dup = ok(await call("CEO", "POST", `/api/regions/${ids.BLR}/areas`, { name: " JAYA nagar " }), 201);
    assert.equal(dup.area.code, "BLR-JAY-02");
    ok(await call("CEO", "DELETE", `/api/areas/${dup.area.id}`));

    const kuv = ok(await call("SM", "POST", `/api/regions/${ids.MYS}/areas`, { name: "Kuvempunagar" }), 201);
    assert.equal(kuv.area.code, "MYS-KUV-01");
    ids.KUV = kuv.area.id;

    fails(await call("CEO", "POST", `/api/regions/${ids.BLR}/areas`, { name: "Ab" }), 400, "AREA_SHORT_CODE_REQUIRED");
    fails(await call("CEO", "POST", `/api/regions/${ids.BLR}/areas`, { name: "Jayanagar", short_code: "JAYA" }), 400, "VALIDATION_ERROR");
    for (const who of ["RBM1", "ASM1", "MR1"]) {
      fails(await call(who, "POST", `/api/regions/${ids.BLR}/areas`, { name: "Indiranagar" }), 403, "FORBIDDEN");
      fails(await call(who, "PATCH", `/api/areas/${ids.JAY}`, { name: "Nope" }), 403, "FORBIDDEN");
      fails(await call(who, "DELETE", `/api/areas/${ids.JAY}`), 403, "FORBIDDEN");
    }
    // A Senior Manager outside the state cannot see the Region at all.
    fails(await call("SM2", "POST", `/api/regions/${ids.BLR}/areas`, { name: "Indiranagar" }), 404, "REGION_NOT_FOUND");

    const renamed = ok(await call("SM", "PATCH", `/api/areas/${ids.JYM}`, { name: "Jaya Mahal" }));
    assert.deepEqual([renamed.area.name, renamed.area.code], ["Jaya Mahal", "BLR-JYM-01"]);
  });

  it("3. RBM groups tray Areas into Zones; zoned or foreign-Region Areas are refused", async () => {
    const popup = ok(await call("RBM1", "GET", `/api/regions/${ids.BLR}/areas`));
    assert.deepEqual(popup.items.map((a: Json) => [a.code, a.is_available, a.zone_name]), [["BLR-JAY-01", true, null], ["BLR-JYM-01", true, null]]);
    assert.deepEqual(ok(await call("RBM1", "GET", `/api/regions/${ids.BLR}/areas?search=mahal`)).items.map((a: Json) => a.code), ["BLR-JYM-01"]);
    fails(await call("RBM2", "GET", `/api/regions/${ids.BLR}/areas`), 404, "REGION_NOT_FOUND");

    const added = ok(await call("RBM1", "POST", `/api/zones/${ids.BLR_Z1}/areas`, { area_ids: [ids.JAY, ids.JYM] }));
    assert.equal(added.added, 2);
    assert.equal(added.zone.area_count, 2);
    ok(await call("RBM1", "POST", `/api/zones/${ids.BLR_Z1}/areas`, { area_ids: [ids.JAY] })); // retry is harmless

    const zone2 = ok(await call("RBM1", "POST", `/api/regions/${ids.BLR}/zones`, {}), 201);
    assert.equal(zone2.zone.name, "ZONE 2");
    ids.BLR_Z2 = zone2.zone.id;
    assert.equal(zone2.zone.asm, null);
    fails(await call("RBM1", "POST", `/api/regions/${ids.BLR}/zones`, { name: "ZONE 2" }), 409, "ZONE_NAME_TAKEN");

    const locked = fails(await call("RBM1", "POST", `/api/zones/${ids.BLR_Z2}/areas`, { area_ids: [ids.JAY] }), 409, "AREA_ALREADY_IN_ZONE");
    assert.equal(locked.details.areas[0].code, "BLR-JAY-01");
    fails(await call("RBM1", "POST", `/api/zones/${ids.BLR_Z1}/areas`, { area_ids: [ids.KUV] }), 400, "AREA_IN_DIFFERENT_REGION");
    fails(await call("RBM1", "POST", `/api/zones/${ids.BLR_Z1}/areas`, { area_ids: [] }), 400, "VALIDATION_ERROR");
    fails(await call("RBM2", "POST", `/api/zones/${ids.BLR_Z1}/areas`, { area_ids: [ids.JAY] }), 404, "ZONE_NOT_FOUND");
    fails(await call("RBM2", "PATCH", `/api/zones/${ids.BLR_Z1}`, { name: "Hijack" }), 404, "ZONE_NOT_FOUND");

    const renamed = ok(await call("RBM1", "PATCH", `/api/zones/${ids.BLR_Z2}`, { name: "South Zone" }));
    assert.equal(renamed.zone.name, "South Zone");
    ok(await call("RBM1", "PATCH", `/api/zones/${ids.BLR_Z2}`, { name: "ZONE 2" }));

    const zones = ok(await call("CEO", "GET", `/api/zones?cityId=${ids.BLR}`));
    assert.deepEqual(zones.items.find((z: Json) => z.id === ids.BLR_Z1).areas.map((a: Json) => a.code), ["BLR-JAY-01", "BLR-JYM-01"]);
    ok(await call("ASM1", "GET", "/api/zones")); // readable role, empty until they hold a Zone
  });

  it("4. one ASM may hold Zones in several Regions; another RBM's ASM, or a non-ASM, is refused", async () => {
    for (const zone of ["BLR_Z1", "MYS_Z1"]) {
      const body = ok(await call("RBM1", "PATCH", `/api/zones/${ids[zone]}/asm`, { asm_id: users.ASM1!.id }));
      assert.equal(body.zone.asm.id, users.ASM1!.id);
    }
    ok(await call("RBM1", "PATCH", `/api/zones/${ids.BLR_Z2}/asm`, { asm_id: users.ASM2!.id }));

    fails(await call("RBM1", "PATCH", `/api/zones/${ids.BLR_Z1}/asm`, { asm_id: users.ASM_OTHER!.id }), 403, "ASM_NOT_DIRECT_REPORT");
    fails(await call("RBM1", "PATCH", `/api/zones/${ids.BLR_Z1}/asm`, { asm_id: crypto.randomUUID() }), 403, "ASM_NOT_DIRECT_REPORT");
    fails(await call("RBM1", "PATCH", `/api/zones/${ids.BLR_Z1}/asm`, { asm_id: users.MR1!.id }), 403, "ASM_NOT_DIRECT_REPORT");
    fails(await call("ASM1", "PATCH", `/api/zones/${ids.BLR_Z1}/asm`, { asm_id: users.ASM1!.id }), 403, "FORBIDDEN");

    const mine = ok(await call("ASM1", "GET", "/api/my-territories"));
    assert.deepEqual(mine.zones.map((z: Json) => [z.region.code, z.name, z.areas.length]), [["BLR", "ZONE 1", 2], ["MYS", "ZONE 1", 0]]);
    assert.equal(mine.zones[0].areas.every((a: Json) => a.needs_mr), true, "Areas start as 'Needs MR assignment'");
  });

  it("5. ASM adds Micro-Areas, assigns an MR, swaps in one click, then benches", async () => {
    for (const block of ["8th Block", "9th Block"]) {
      const created = ok(await call("ASM1", "POST", `/api/areas/${ids.JAY}/micro-areas`, { name: block }), 201);
      ids[block] = created.micro_area.id;
    }
    fails(await call("ASM1", "POST", `/api/areas/${ids.JAY}/micro-areas`, { name: "8th Block" }), 409, "MICRO_AREA_NAME_TAKEN");
    fails(await call("ASM2", "POST", `/api/areas/${ids.JAY}/micro-areas`, { name: "Elsewhere" }), 404, "AREA_NOT_FOUND");
    fails(await call("RBM1", "POST", `/api/areas/${ids.JAY}/micro-areas`, { name: "Elsewhere" }), 403, "FORBIDDEN");
    fails(await call("MR1", "GET", `/api/areas/${ids.JAY}/micro-areas`), 404, "AREA_NOT_FOUND"); // not assigned to MR1 yet

    const renamed = ok(await call("ASM1", "PATCH", `/api/micro-areas/${ids["8th Block"]}`, { name: "8th Blk" }));
    assert.equal(renamed.micro_area.name, "8th Blk");
    ok(await call("ASM1", "PATCH", `/api/micro-areas/${ids["8th Block"]}`, { name: "8th Block" }));
    fails(await call("ASM2", "PATCH", `/api/micro-areas/${ids["8th Block"]}`, { name: "Hijack" }), 404, "MICRO_AREA_NOT_FOUND");

    // Doctors hang off Micro-Areas (inserted as owner: ground truth for the later zero-UPDATE proof).
    for (const [name, block] of [["Dr Eight", "8th Block"], ["Dr Nine", "9th Block"]] as const) {
      await owner(
        `INSERT INTO public.doctors (full_name, facility_type, micro_area_id, latitude, longitude, pin_accuracy_meters,
                                     pin_captured_at, status, created_by, approved_by, approved_at)
         VALUES ($1, 'FRONT_DOOR', $2, 12.93, 77.58, 8, now(), 'ACTIVE', $3, $3, now())`,
        [name, ids[block], users.ASM1!.id],
      );
    }

    // Assignment is limited to the ASM's own, active MRs.
    fails(await call("ASM1", "POST", `/api/areas/${ids.JAY}/mr`, { mr_id: users.MR3!.id }), 403, "MR_NOT_DIRECT_REPORT");
    fails(await call("RBM1", "POST", `/api/areas/${ids.JAY}/mr`, { mr_id: users.MR1!.id }), 403, "FORBIDDEN");
    fails(await call("ASM2", "POST", `/api/areas/${ids.JAY}/mr`, { mr_id: users.MR3!.id }), 404, "AREA_NOT_FOUND");

    const first = ok(await call("ASM1", "POST", `/api/areas/${ids.JAY}/mr`, { mr_id: users.MR1!.id }), 201);
    assert.deepEqual([first.swapped, first.previous_mr_id], [false, null]);
    const mr1 = ok(await call("MR1", "GET", "/api/my-territories"));
    assert.deepEqual(mr1.areas.map((a: Json) => [a.code, a.micro_areas.map((m: Json) => m.name)]), [["BLR-JAY-01", ["8th Block", "9th Block"]]]);
    assert.equal(ok(await call("MR1", "GET", `/api/areas/${ids.JAY}/micro-areas`)).items.length, 2);

    // One click swaps MR-1 for MR-2: the old MR loses the Area at once, history keeps both rows.
    const swap = ok(await call("ASM1", "POST", `/api/areas/${ids.JAY}/mr`, { mr_id: users.MR2!.id }), 201);
    assert.deepEqual([swap.swapped, swap.previous_mr_id], [true, users.MR1!.id]);
    assert.deepEqual(ok(await call("MR1", "GET", "/api/my-territories")).areas, []);
    assert.equal(ok(await call("MR2", "GET", "/api/my-territories")).areas.length, 1);
    const history = ok(await call("ASM1", "GET", `/api/areas/${ids.JAY}/mr-history`));
    assert.deepEqual(history.items.map((h: Json) => [h.mr.full_name, h.is_active]), [["MR2", true], ["MR1", false]]);
    assert.equal(history.items[1].unassigned_by, users.ASM1!.id);
    assert.equal(ok(await call("RBM1", "GET", `/api/areas/${ids.JAY}/mr-history`)).items.length, 2);

    const same = ok(await call("ASM1", "POST", `/api/areas/${ids.JAY}/mr`, { mr_id: users.MR2!.id }));
    assert.equal(same.swapped, false, "re-sending the active MR is idempotent");

    // Bench: ends the assignment with nobody replacing it; MR-2 immediately sees nothing.
    const benched = ok(await call("ASM1", "DELETE", `/api/areas/${ids.JAY}/mr`));
    assert.deepEqual([benched.ended, benched.previous_mr_id], [true, users.MR2!.id]);
    assert.deepEqual(ok(await call("MR2", "GET", "/api/my-territories")).areas, []);
    fails(await call("MR2", "GET", `/api/areas/${ids.JAY}/micro-areas`), 404, "AREA_NOT_FOUND");
    assert.equal(ok(await call("ASM1", "DELETE", `/api/areas/${ids.JAY}/mr`)).ended, false);
    assert.equal(ok(await call("ASM1", "GET", `/api/areas/${ids.JAY}/mr-history`)).items.length, 2, "history is never deleted");
    assert.equal((await owner("SELECT 1 FROM public.area_assignments WHERE area_id = $1 AND unassigned_at IS NULL", [ids.JAY])).length, 0);
  });

  it("6. moving an Area to another ASM's Zone, or to the tray, ends its MR; same-ASM moves keep it", async () => {
    ok(await call("ASM1", "POST", `/api/areas/${ids.JAY}/mr`, { mr_id: users.MR1!.id }), 201);
    const away = ok(await call("RBM1", "PATCH", `/api/areas/${ids.JAY}/zone`, { zone_id: ids.BLR_Z2 })); // ASM-1 -> ASM-2
    assert.equal(away.mr_assignment_ended, true);
    assert.equal(away.area.zone_id, ids.BLR_Z2);
    assert.deepEqual(ok(await call("MR1", "GET", "/api/my-territories")).areas, []);
    assert.equal(ok(await call("ASM1", "GET", "/api/my-territories")).zones[0].areas.length, 1, "ASM-1 only keeps Jayamahal");
    const asm2 = ok(await call("ASM2", "GET", "/api/my-territories"));
    assert.deepEqual([asm2.zones[0].areas[0].code, asm2.zones[0].areas[0].needs_mr], ["BLR-JAY-01", true]);
    ok(await call("ASM2", "POST", `/api/areas/${ids.JAY}/mr`, { mr_id: users.MR3!.id }), 201);

    const back = ok(await call("RBM1", "PATCH", `/api/areas/${ids.JAY}/zone`, { zone_id: ids.BLR_Z1 }));
    assert.equal(back.mr_assignment_ended, true, "MR-3 belongs to ASM-2, so it ends when the Area leaves");
    assert.equal(ok(await call("RBM1", "PATCH", `/api/areas/${ids.JAY}/zone`, { zone_id: ids.BLR_Z1 })).mr_assignment_ended, false);

    fails(await call("RBM1", "PATCH", `/api/areas/${ids.JAY}/zone`, { zone_id: ids.MYS_Z1 }), 400, "ZONE_IN_DIFFERENT_REGION");
    fails(await call("RBM1", "PATCH", `/api/areas/${ids.JAY}/zone`, { zone_id: crypto.randomUUID() }), 404, "ZONE_NOT_FOUND");
    fails(await call("RBM2", "PATCH", `/api/areas/${ids.JAY}/zone`, { zone_id: null }), 404, "AREA_NOT_FOUND");
    fails(await call("ASM1", "PATCH", `/api/areas/${ids.JAY}/zone`, { zone_id: null }), 403, "FORBIDDEN");

    // Between two Zones of the SAME ASM the MR stays.
    ids.BLR_Z3 = ok(await call("RBM1", "POST", `/api/regions/${ids.BLR}/zones`, {}), 201).zone.id;
    ok(await call("RBM1", "PATCH", `/api/zones/${ids.BLR_Z3}/asm`, { asm_id: users.ASM1!.id }));
    ok(await call("ASM1", "POST", `/api/areas/${ids.JYM}/mr`, { mr_id: users.MR2!.id }), 201);
    const sameAsm = ok(await call("RBM1", "PATCH", `/api/areas/${ids.JYM}/zone`, { zone_id: ids.BLR_Z3 }));
    assert.equal(sameAsm.mr_assignment_ended, false);
    assert.equal(ok(await call("MR2", "GET", "/api/my-territories")).areas[0].code, "BLR-JYM-01");

    // Handing the Zone to a different ASM ends it as well; so does ungrouping.
    const handed = ok(await call("RBM1", "PATCH", `/api/zones/${ids.BLR_Z3}/asm`, { asm_id: users.ASM2!.id }));
    assert.equal(handed.mr_assignments_ended, 1);
    assert.deepEqual(ok(await call("MR2", "GET", "/api/my-territories")).areas, []);
    ok(await call("RBM1", "PATCH", `/api/zones/${ids.BLR_Z3}/asm`, { asm_id: users.ASM1!.id }));
    ok(await call("ASM1", "POST", `/api/areas/${ids.JYM}/mr`, { mr_id: users.MR2!.id }), 201);
    const ungrouped = ok(await call("RBM1", "PATCH", `/api/areas/${ids.JYM}/zone`, { zone_id: null }));
    assert.deepEqual([ungrouped.area.zone_id, ungrouped.mr_assignment_ended], [null, true]);

    // Deleting a Zone returns its Areas to the tray (and would end their MRs).
    ok(await call("RBM1", "POST", `/api/zones/${ids.BLR_Z3}/areas`, { area_ids: [ids.JYM] }));
    const deleted = ok(await call("RBM1", "DELETE", `/api/zones/${ids.BLR_Z3}`));
    assert.deepEqual([deleted.areas_returned_to_tray, deleted.mr_assignments_ended], [1, 0]);
    assert.equal(ok(await call("RBM1", "GET", `/api/regions/${ids.BLR}/areas`)).items.find((a: Json) => a.code === "BLR-JYM-01").is_available, true);
    fails(await call("RBM1", "DELETE", `/api/zones/${ids.BLR_Z3}`), 404, "ZONE_NOT_FOUND");
    fails(await call("ASM1", "DELETE", `/api/zones/${ids.BLR_Z1}`), 403, "FORBIDDEN");
  });

  it("7. Area split: ASM requests, RBM approves; codes become 01A / 01B and doctors are never rewritten", async () => {
    // Pieces for the validation cases: a Micro-Area that belongs to a different Area.
    ok(await call("RBM1", "POST", `/api/zones/${ids.MYS_Z1}/areas`, { area_ids: [ids.KUV] }));
    const blockK = ok(await call("ASM1", "POST", `/api/areas/${ids.KUV}/micro-areas`, { name: "Block K" }), 201).micro_area.id;

    const request = (body: Json, who = "ASM1") => call(who, "POST", "/api/territory-splits", body);
    const both = [ids["8th Block"], ids["9th Block"]];
    fails(await request({ source_area_id: ids.JAY, micro_area_ids: both, new_area_name: "Jayanagar East" }), 400, "SPLIT_MUST_KEEP_A_MICRO_AREA");
    fails(await request({ source_area_id: ids.JAY, micro_area_ids: [blockK], new_area_name: "Jayanagar East" }), 400, "MICRO_AREA_NOT_IN_SOURCE");
    fails(await request({ source_area_id: ids.JAY, micro_area_ids: [], new_area_name: "Jayanagar East" }), 400, "VALIDATION_ERROR");
    fails(await request({ source_area_id: ids.JAY, micro_area_ids: [ids["9th Block"]], new_area_name: "Jayanagar East" }, "RBM1"), 403, "FORBIDDEN");
    fails(await request({ source_area_id: ids.JAY, micro_area_ids: [ids["9th Block"]], new_area_name: "Other" }, "ASM2"), 404, "AREA_NOT_FOUND");
    fails(await request({ source_area_id: ids.JAY, micro_area_ids: [ids["9th Block"]], new_area_name: "Jayamahal 2", new_area_short_code: "JYM" }), 409, "AREA_CODE_PREFIX_TAKEN");

    const asked = ok(await request({ source_area_id: ids.JAY, micro_area_ids: [ids["9th Block"]], new_area_name: "Jayanagar East" }), 201).split;
    assert.deepEqual([asked.status, asked.proposed_source_code, asked.proposed_new_code], ["PENDING", "BLR-JAY-01A", "BLR-JAY-01B"]);
    fails(await request({ source_area_id: ids.JAY, micro_area_ids: [ids["9th Block"]], new_area_name: "Again" }), 409, "SPLIT_ALREADY_PENDING");

    assert.equal(ok(await call("RBM1", "GET", "/api/territory-splits?status=PENDING")).items.length, 1);
    assert.equal(ok(await call("ASM1", "GET", "/api/territory-splits")).items.length, 1);
    assert.equal(ok(await call("ASM2", "GET", "/api/territory-splits")).items.length, 0);
    assert.equal(ok(await call("RBM2", "GET", "/api/territory-splits")).items.length, 0);
    assert.equal(ok(await call("CEO", "GET", "/api/territory-splits?status=PENDING")).items.length, 1);
    fails(await call("RBM2", "POST", `/api/territory-splits/${asked.id}/approve`, {}), 404, "SPLIT_NOT_FOUND");
    fails(await call("ASM1", "POST", `/api/territory-splits/${asked.id}/approve`, {}), 403, "FORBIDDEN");

    const before = await entityVersions();
    assert.equal(before.length, 2);
    const approved = ok(await call("RBM1", "POST", `/api/territory-splits/${asked.id}/approve`, {}));
    assert.equal(approved.split.status, "APPROVED");
    assert.deepEqual([approved.source_area.code, approved.new_area.code], ["BLR-JAY-01A", "BLR-JAY-01B"]);
    assert.deepEqual([approved.new_area.zone_id, approved.new_area.name, approved.micro_areas_moved], [ids.BLR_Z1, "Jayanagar East", 1]);
    ids.JAY_EAST = approved.new_area.id;

    const blocksOf = async (area: string | undefined) => (await call("ASM1", "GET", `/api/areas/${area}/micro-areas`)).body.items.map((m: Json) => m.name);
    assert.deepEqual(await blocksOf(ids.JAY), ["8th Block"]);
    assert.deepEqual(await blocksOf(ids.JAY_EAST), ["9th Block"]);
    assert.deepEqual(await entityVersions(), before, "zero doctor / chemist UPDATEs");
    assert.equal(
      (await owner<{ n: number }>("SELECT count(*)::int AS n FROM public.doctors AS d JOIN public.micro_areas AS m ON m.id = d.micro_area_id WHERE m.area_id = $1", [ids.JAY_EAST]))[0]!.n,
      1,
    );
    assert.equal(ok(await call("ASM1", "GET", "/api/my-territories")).zones[0].areas.find((a: Json) => a.code === "BLR-JAY-01B").needs_mr, true);
    fails(await call("RBM1", "POST", `/api/territory-splits/${asked.id}/approve`, {}), 409, "SPLIT_NOT_PENDING");

    // Rejection needs a reason; a second split of the same family takes the next letter.
    for (const name of ["Block X", "Block Y"]) {
      ids[name] = ok(await call("ASM1", "POST", `/api/areas/${ids.JAY_EAST}/micro-areas`, { name }), 201).micro_area.id;
    }
    const second = ok(await request({ source_area_id: ids.JAY_EAST, micro_area_ids: [ids["Block Y"]], new_area_name: "Jayanagar East 2" }), 201).split;
    assert.deepEqual([second.proposed_source_code, second.proposed_new_code], ["BLR-JAY-01B", "BLR-JAY-01C"]);
    fails(await call("RBM1", "POST", `/api/territory-splits/${second.id}/reject`, {}), 400, "VALIDATION_ERROR");
    const rejected = ok(await call("RBM1", "POST", `/api/territory-splits/${second.id}/reject`, { reason: "Too small to staff" })).split;
    assert.deepEqual([rejected.status, rejected.rejection_reason], ["REJECTED", "Too small to staff"]);
    assert.equal(ok(await call("ASM1", "GET", "/api/territory-splits?status=REJECTED")).items.length, 1);
    fails(await call("RBM1", "POST", `/api/territory-splits/${second.id}/approve`, {}), 409, "SPLIT_NOT_PENDING");
    assert.deepEqual(await blocksOf(ids.JAY_EAST), ["9th Block", "Block X", "Block Y"], "a rejected split moves nothing");

    // With a short code the new Area gets its own code and the source keeps its own.
    const third = ok(await request({ source_area_id: ids.JAY_EAST, micro_area_ids: [ids["Block Y"]], new_area_name: "Jayanagar West", new_area_short_code: "jyw" }), 201).split;
    assert.deepEqual([third.proposed_source_code, third.proposed_new_code], ["BLR-JAY-01B", "BLR-JYW-01"]);
    const done = ok(await call("RBM1", "POST", `/api/territory-splits/${third.id}/approve`, {}));
    assert.deepEqual([done.source_area.code, done.new_area.code], ["BLR-JAY-01B", "BLR-JYW-01"]);
    assert.deepEqual(await blocksOf(done.new_area.id), ["Block Y"]);
  });

  it("8. guards: used Areas and Micro-Areas cannot be deleted; history and doctors are never lost", async () => {
    fails(await call("CEO", "DELETE", `/api/areas/${ids.JAY}`), 409, "AREA_HAS_MICRO_AREAS");
    fails(await call("CEO", "DELETE", `/api/areas/${ids.JYM}`), 409, "AREA_HAS_MR_HISTORY");
    fails(await call("ASM1", "DELETE", `/api/micro-areas/${ids["8th Block"]}`), 409, "MICRO_AREA_IN_USE");
    fails(await call("RBM1", "DELETE", `/api/micro-areas/${ids["8th Block"]}`), 403, "FORBIDDEN");

    const temp = ok(await call("ASM1", "POST", `/api/areas/${ids.JAY}/micro-areas`, { name: "Temp" }), 201).micro_area.id;
    ok(await call("ASM1", "DELETE", `/api/micro-areas/${temp}`));
    fails(await call("ASM1", "DELETE", `/api/micro-areas/${temp}`), 404, "MICRO_AREA_NOT_FOUND");

    const fresh = ok(await call("CEO", "POST", `/api/regions/${ids.MYS}/areas`, { name: "Hebbal" }), 201).area.id;
    ok(await call("CEO", "DELETE", `/api/areas/${fresh}`));
    fails(await call("CEO", "DELETE", `/api/areas/${fresh}`), 404, "AREA_NOT_FOUND");

    assert.equal((await owner<{ n: number }>("SELECT count(*)::int AS n FROM public.doctors"))[0]!.n, 2);
  });

  it("9. a suspended manager or MR gets 401 USER_SUSPENDED on territory endpoints at once", async () => {
    for (const who of ["RBM2", "MR2", "ASM2"]) {
      await owner("UPDATE public.users SET status = 'SUSPENDED', status_changed_at = now() WHERE id = $1", [users[who]!.id]);
    }
    fails(await call("RBM2", "GET", "/api/zones"), 401, "USER_SUSPENDED");
    fails(await call("RBM2", "POST", `/api/regions/${ids.TUM}/zones`, {}), 401, "USER_SUSPENDED");
    fails(await call("MR2", "GET", "/api/my-territories"), 401, "USER_SUSPENDED");
    fails(await call("ASM2", "POST", `/api/areas/${ids.JAY}/micro-areas`, { name: "Ghost" }), 401, "USER_SUSPENDED");
    assert.equal(ok(await call("ASM1", "GET", "/api/my-territories")).role, "ASM", "other users are unaffected");

    // Suspended users cannot be assigned: the 403 / 400 guards read live status.
    fails(await call("ASM1", "POST", `/api/areas/${ids.JAY}/mr`, { mr_id: users.MR2!.id }), 400, "MR_NOT_ACTIVE");
    fails(await call("RBM1", "PATCH", `/api/zones/${ids.BLR_Z1}/asm`, { asm_id: users.ASM2!.id }), 400, "ASM_NOT_ACTIVE");
  });
});
