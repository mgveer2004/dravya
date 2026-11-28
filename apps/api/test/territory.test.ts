import "./support/quiet.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Role } from "@dravya/shared";
import { hashPassword } from "../src/auth/password.ts";
import { createSessions, type Sessions } from "../src/db/session.ts";
import type { DbClient } from "../src/db/types.ts";
import { createTestDatabase, type TestDatabase } from "./support/pglite.ts";

type Person = { id: string; role: Role };

describe("territory: Region -> Zone -> Area -> Micro-Area (PGlite, RLS)", () => {
  let database: TestDatabase;
  let sessions: Sessions;
  const people: Record<string, Person> = {};
  const ids: Record<string, string> = {};

  /** Superuser (owner) query: setup and ground truth only, never used to prove visibility. */
  const owner = async <T>(text: string, params: unknown[] = []) =>
    (await database.pg.query<T>(text, params)).rows;

  const as = <T>(who: string, fn: (client: DbClient) => Promise<T>) => {
    const p = people[who]!;
    return sessions.withSession(p.id, p.role, fn);
  };

  const visibleDoctors = (who: string) =>
    as(who, async (c) => (await c.query<{ full_name: string }>("SELECT full_name FROM public.doctors ORDER BY 1")).rows.map((r) => r.full_name));

  /** xmin changes on every UPDATE of a row, so equal xmins prove zero doctor / chemist writes. */
  const entityVersions = async () =>
    owner<{ id: string; xmin: string; updated_at: Date }>(
      `SELECT id, xmin::text, updated_at FROM public.doctors
       UNION ALL SELECT id, xmin::text, updated_at FROM public.chemists ORDER BY id`,
    );

  const addUser = async (key: string, role: Role, manager: string | null, n: number) => {
    const hash = await hashPassword("TerritoryPass123");
    const [row] = await owner<{ id: string }>(
      `INSERT INTO public.users (full_name, email, phone, role, manager_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, false) RETURNING id`,
      [key, `${key.toLowerCase()}@dravya.test`, `+91981000${String(n).padStart(4, "0")}`, role, manager ? people[manager]!.id : null, hash],
    );
    people[key] = { id: row!.id, role };
  };

  const insertArea = (who: string, city: string, zone: string | null, name: string, code: string) =>
    as(who, async (c) => {
      const [, areaCode, number] = code.split("-") as [string, string, string];
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, split_suffix, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [ids[city], zone ? ids[zone] : null, name, code, areaCode, parseInt(number, 10), number.match(/[A-Z]$/)?.[0] ?? null, people[who]!.id],
      );
      return rows[0]!.id;
    });

  before(async () => {
    database = await createTestDatabase();
    sessions = createSessions({ request: database.db, admin: database.db });

    await addUser("CEO", "CEO", null, 1);
    await addUser("SM", "SENIOR_MANAGER", "CEO", 2);
    await addUser("RBM", "RBM", "SM", 3);
    await addUser("RBM2", "RBM", "SM", 4);
    await addUser("ASM1", "ASM", "RBM", 5);
    await addUser("ASM2", "ASM", "RBM", 6);
    await addUser("MR", "MR", "ASM1", 7);

    const [ka] = await owner<{ id: string }>(
      "INSERT INTO public.states (code, name, senior_manager_user_id) VALUES ('KA', 'Karnataka', $1) RETURNING id",
      [people.SM!.id],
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
    await database?.close();
  });

  it("1 Region = at most 1 RBM; 1 RBM may hold many Regions; rbm_id must be an RBM", async () => {
    const assign = (city: string, rbm: string) =>
      as("SM", (c) =>
        c.query("INSERT INTO public.region_rbm_assignments (city_id, rbm_id, assigned_by) VALUES ($1, $2, $3)", [
          ids[city],
          people[rbm]!.id,
          people.SM!.id,
        ]),
      );

    await assign("BLR", "RBM");
    await assign("MYS", "RBM");
    await assert.rejects(assign("BLR", "RBM2"), /region_rbm_assignments_city_id_unique/);
    await assert.rejects(assign("TUM", "ASM1"), /must reference a RBM/);

    const held = await owner<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.region_rbm_assignments WHERE rbm_id = $1",
      [people.RBM!.id],
    );
    assert.equal(held[0]!.n, 2);

    // An RBM cannot assign Regions to themselves.
    await assert.rejects(
      as("RBM", (c) =>
        c.query("INSERT INTO public.region_rbm_assignments (city_id, rbm_id, assigned_by) VALUES ($1, $2, $2)", [ids.TUM, people.RBM!.id]),
      ),
      /row-level security/,
    );

    // A Region holder cannot be demoted (a hierarchy-valid demotion, so only the territory guard can stop it).
    await assign("TUM", "RBM2");
    await assert.rejects(
      owner("UPDATE public.users SET role = 'ASM', manager_id = $1 WHERE id = $2", [people.RBM!.id, people.RBM2!.id]),
      /Reassign the Regions \/ Zones/,
    );
  });

  it("the Region's RBM creates Zones (ASM optional, ASM may span Regions); other RBMs cannot", async () => {
    const zone = (city: string, name: string, asm: string | null) =>
      as("RBM", async (c) => {
        const { rows } = await c.query<{ id: string }>(
          "INSERT INTO public.zones (city_id, name, asm_id) VALUES ($1, $2, $3) RETURNING id",
          [ids[city], name, asm ? people[asm]!.id : null],
        );
        return rows[0]!.id;
      });

    ids.BLR_Z1 = await zone("BLR", "ZONE 1", null);
    ids.BLR_Z2 = await zone("BLR", "ZONE 2", "ASM2");
    ids.MYS_Z1 = await zone("MYS", "ZONE 1", "ASM1");
    await as("RBM", (c) => c.query("UPDATE public.zones SET asm_id = $1 WHERE id = $2", [people.ASM1!.id, ids.BLR_Z1]));

    const asm1Zones = await as("ASM1", async (c) => (await c.query("SELECT id FROM public.zones")).rows.length);
    assert.equal(asm1Zones, 2, "ASM1 holds Bengaluru ZONE 1 and Mysore ZONE 1");

    await assert.rejects(
      as("RBM", (c) => c.query("UPDATE public.zones SET asm_id = $1 WHERE id = $2", [people.MR!.id, ids.BLR_Z1])),
      /row-level security|must reference a ASM/,
    );
    await assert.rejects(owner("UPDATE public.zones SET asm_id = $1 WHERE id = $2", [people.MR!.id, ids.BLR_Z1]), /must reference a ASM/);
    await assert.rejects(
      as("RBM2", (c) => c.query("INSERT INTO public.zones (city_id, name) VALUES ($1, 'ZONE 9')", [ids.BLR])),
      /row-level security/,
    );
    assert.equal(await as("RBM2", async (c) => (await c.query("SELECT id FROM public.zones")).rows.length), 0);
  });

  it("Areas start in the Region tray, then join a Zone; Micro-Areas and doctors hang below", async () => {
    ids.JAY = await insertArea("RBM", "BLR", null, "Jayanagar", "BLR-JAY-01");
    const tray = await as("RBM", async (c) =>
      (await c.query<{ code: string }>("SELECT code FROM public.areas WHERE city_id = $1 AND zone_id IS NULL", [ids.BLR])).rows,
    );
    assert.deepEqual(tray.map((r) => r.code), ["BLR-JAY-01"]);
    assert.deepEqual(await visibleDoctors("ASM1"), []);

    await as("RBM", (c) => c.query("UPDATE public.areas SET zone_id = $1 WHERE id = $2", [ids.BLR_Z1, ids.JAY]));

    for (const block of ["8th Block", "9th Block"]) {
      ids[block] = await as("RBM", async (c) => {
        const { rows } = await c.query<{ id: string }>(
          "INSERT INTO public.micro_areas (area_id, name, created_by) VALUES ($1, $2, $3) RETURNING id",
          [ids.JAY, block, people.RBM!.id],
        );
        return rows[0]!.id;
      });
    }

    // Created by the RBM, so ASM visibility below comes only from territory, never from authorship.
    for (const [name, block] of [["Dr Eight", "8th Block"], ["Dr Nine", "9th Block"]] as const) {
      await owner(
        `INSERT INTO public.doctors (full_name, facility_type, micro_area_id, latitude, longitude, pin_accuracy_meters,
                                     pin_captured_at, status, created_by, approved_by, approved_at)
         VALUES ($1, 'FRONT_DOOR', $2, 12.93, 77.58, 8, now(), 'ACTIVE', $3, $3, now())`,
        [name, ids[block], people.RBM!.id],
      );
    }
    await owner(
      `INSERT INTO public.chemists (name, micro_area_id, latitude, longitude, pin_accuracy_meters, pin_captured_at,
                                    status, created_by, approved_by, approved_at)
       VALUES ('Eight Pharma', $1, 12.93, 77.58, 8, now(), 'ACTIVE', $2, $2, now())`,
      [ids["8th Block"], people.RBM!.id],
    );

    assert.deepEqual(await visibleDoctors("ASM1"), ["Dr Eight", "Dr Nine"]);
    assert.deepEqual(await visibleDoctors("ASM2"), []);
  });

  it("moving an Area ZONE 1 -> ZONE 2 re-scopes its Micro-Areas and doctors with zero doctor/chemist UPDATEs", async () => {
    const before = await entityVersions();
    await as("RBM", (c) => c.query("UPDATE public.areas SET zone_id = $1 WHERE id = $2", [ids.BLR_Z2, ids.JAY]));

    assert.deepEqual(await visibleDoctors("ASM1"), []);
    assert.deepEqual(await visibleDoctors("ASM2"), ["Dr Eight", "Dr Nine"]);
    const asm2Blocks = await as("ASM2", async (c) => (await c.query("SELECT id FROM public.micro_areas")).rows.length);
    assert.equal(asm2Blocks, 2);
    const asm2Chemists = await as("ASM2", async (c) => (await c.query("SELECT id FROM public.chemists")).rows.length);
    assert.equal(asm2Chemists, 1);
    assert.deepEqual(await entityVersions(), before);
  });

  it("ungrouping an Area (zone_id NULL) keeps it intact in the Region tray", async () => {
    const before = await entityVersions();
    await as("RBM", (c) => c.query("UPDATE public.areas SET zone_id = NULL WHERE id = $1", [ids.JAY]));

    assert.deepEqual(await visibleDoctors("ASM2"), []);
    const [counts] = await owner<{ areas: number; blocks: number; doctors: number }>(
      `SELECT (SELECT count(*)::int FROM public.areas WHERE id = $1 AND zone_id IS NULL) AS areas,
              (SELECT count(*)::int FROM public.micro_areas WHERE area_id = $1) AS blocks,
              (SELECT count(*)::int FROM public.doctors) AS doctors`,
      [ids.JAY],
    );
    assert.deepEqual(counts, { areas: 1, blocks: 2, doctors: 2 });
    const tray = await as("RBM", async (c) =>
      (await c.query("SELECT id FROM public.areas WHERE zone_id IS NULL AND city_id = $1", [ids.BLR])).rows.length,
    );
    assert.equal(tray, 1);
    assert.deepEqual(await entityVersions(), before);
  });

  it("splitting an Area (UPDATE micro_areas SET area_id) moves its doctors with zero doctor UPDATEs", async () => {
    await as("RBM", (c) =>
      c.query("UPDATE public.areas SET zone_id = $1, code = 'BLR-JAY-01A', split_suffix = 'A' WHERE id = $2", [ids.BLR_Z2, ids.JAY]),
    );
    ids.JAY_B = await insertArea("RBM", "BLR", "BLR_Z1", "Jayanagar B", "BLR-JAY-01B");

    const before = await entityVersions();
    await as("RBM", (c) => c.query("UPDATE public.micro_areas SET area_id = $1 WHERE id = $2", [ids.JAY_B, ids["9th Block"]]));

    assert.deepEqual(await visibleDoctors("ASM1"), ["Dr Nine"]);
    assert.deepEqual(await visibleDoctors("ASM2"), ["Dr Eight"]);
    assert.deepEqual(await entityVersions(), before);

    // An MR sees doctors only through their actively assigned Area.
    await as("ASM1", (c) =>
      c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [
        ids.JAY_B,
        people.MR!.id,
        people.ASM1!.id,
      ]),
    );
    assert.deepEqual(await visibleDoctors("MR"), ["Dr Nine"]);
  });

  it("PostgreSQL rejects a Mysore Area in a Bengaluru Zone, and a Zone changing Region under its Areas", async () => {
    ids.MYS_AREA = await insertArea("RBM", "MYS", null, "Saraswathipuram", "MYS-SRP-01");

    await assert.rejects(
      as("RBM", (c) => c.query("UPDATE public.areas SET zone_id = $1 WHERE id = $2", [ids.BLR_Z1, ids.MYS_AREA])),
      /areas_zone_city_fk/,
    );
    await assert.rejects(owner("UPDATE public.areas SET zone_id = $1 WHERE id = $2", [ids.BLR_Z1, ids.MYS_AREA]), /areas_zone_city_fk/);
    await assert.rejects(insertArea("RBM", "MYS", "BLR_Z1", "Kuvempunagar", "MYS-KVP-01"), /areas_zone_city_fk/);
    await assert.rejects(
      owner("UPDATE public.zones SET city_id = $1, name = 'ZONE 7' WHERE id = $2", [ids.MYS, ids.BLR_Z1]),
      /areas_zone_city_fk/,
    );

    await as("RBM", (c) => c.query("UPDATE public.areas SET zone_id = $1 WHERE id = $2", [ids.MYS_Z1, ids.MYS_AREA]));
  });

  it("deleting a Zone returns its Areas to the Region tray instead of deleting them", async () => {
    const before = await entityVersions();
    await owner("DELETE FROM public.zones WHERE id = $1", [ids.BLR_Z1]);
    const [area] = await owner<{ zone_id: string | null; city_id: string }>(
      "SELECT zone_id, city_id FROM public.areas WHERE id = $1",
      [ids.JAY_B],
    );
    assert.deepEqual(area, { zone_id: null, city_id: ids.BLR });
    assert.deepEqual(await visibleDoctors("ASM1"), []);
    assert.deepEqual(await entityVersions(), before);
  });
});
