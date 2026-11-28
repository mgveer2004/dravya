import "./support/quiet.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Role } from "@dravya/shared";
import { hashPassword } from "../src/auth/password.ts";
import { createSessions, type Sessions } from "../src/db/session.ts";
import type { DbClient } from "../src/db/types.ts";
import { createTestDatabase, type TestDatabase } from "./support/pglite.ts";

type Person = { id: string; role: Role };

describe("territory: MR assignment ends when an Area's ASM changes (PGlite, RLS)", () => {
  let database: TestDatabase;
  let sessions: Sessions;
  const people: Record<string, Person> = {};
  const ids: Record<string, string> = {};
  let seq = 0;

  const owner = async <T>(text: string, params: unknown[] = []) =>
    (await database.pg.query<T>(text, params)).rows;

  const as = <T>(who: string, fn: (client: DbClient) => Promise<T>) => {
    const p = people[who]!;
    return sessions.withSession(p.id, p.role, fn);
  };

  const addUser = async (key: string, role: Role, manager: string | null) => {
    seq += 1;
    const [row] = await owner<{ id: string }>(
      `INSERT INTO public.users (full_name, email, phone, role, manager_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, false) RETURNING id`,
      [key, `${key.toLowerCase()}@dravya.test`, `+91982000${String(seq).padStart(4, "0")}`, role, manager ? people[manager]!.id : null, await hashPassword("AssignPass123")],
    );
    people[key] = { id: row!.id, role };
  };

  const makeZone = async (key: string, asm: string | null) => {
    const [row] = await owner<{ id: string }>(
      "INSERT INTO public.zones (city_id, name, asm_id) VALUES ($1, $2, $3) RETURNING id",
      [ids.BLR, key, asm ? people[asm]!.id : null],
    );
    ids[key] = row!.id;
  };

  /** A fresh Area in `zone` with `mr` actively assigned by that Zone's ASM. */
  const areaWithMr = async (key: string, zone: string, asm: string, mr: string) => {
    seq += 1;
    const [area] = await owner<{ id: string }>(
      `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, created_by)
       VALUES ($1, $2, $3, $4, 'JAY', $5, $6) RETURNING id`,
      [ids.BLR, ids[zone], key, `BLR-JAY-${String(seq).padStart(2, "0")}`, seq, people.RBM!.id],
    );
    ids[key] = area!.id;
    await as(asm, (c) =>
      c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [
        area!.id,
        people[mr]!.id,
        people[asm]!.id,
      ]),
    );
  };

  const assignment = async (area: string) =>
    (
      await owner<{ mr: string; ended: boolean; by: string | null; kept: number }>(
        `SELECT mr_user_id AS mr, unassigned_at IS NOT NULL AS ended, unassigned_by AS by,
                (SELECT count(*)::int FROM public.area_assignments WHERE area_id = $1) AS kept
         FROM public.area_assignments WHERE area_id = $1 ORDER BY assigned_at DESC LIMIT 1`,
        [ids[area]],
      )
    )[0]!;

  before(async () => {
    database = await createTestDatabase();
    sessions = createSessions({ request: database.db, admin: database.db });

    await addUser("CEO", "CEO", null);
    await addUser("SM", "SENIOR_MANAGER", "CEO");
    await addUser("RBM", "RBM", "SM");
    await addUser("SURESH", "ASM", "RBM");
    await addUser("ASM2", "ASM", "RBM");
    await addUser("MR1", "MR", "SURESH");
    await addUser("MR2", "MR", "SURESH");
    await addUser("MR3", "MR", "ASM2");

    const [ka] = await owner<{ id: string }>(
      "INSERT INTO public.states (code, name, senior_manager_user_id) VALUES ('KA', 'Karnataka', $1) RETURNING id",
      [people.SM!.id],
    );
    const [blr] = await owner<{ id: string }>(
      "INSERT INTO public.cities (state_id, code, name) VALUES ($1, 'BLR', 'Bengaluru') RETURNING id",
      [ka!.id],
    );
    ids.BLR = blr!.id;
    await owner("INSERT INTO public.region_rbm_assignments (city_id, rbm_id, assigned_by) VALUES ($1, $2, $3)", [
      ids.BLR,
      people.RBM!.id,
      people.SM!.id,
    ]);
    await makeZone("Z_SURESH_1", "SURESH");
    await makeZone("Z_SURESH_2", "SURESH");
    await makeZone("Z_ASM2", "ASM2");
  });

  after(async () => {
    await database?.close();
  });

  const move = (area: string, zone: string | null) =>
    as("RBM", (c) =>
      c.query("UPDATE public.areas SET zone_id = $1 WHERE id = $2", [zone ? ids[zone] : null, ids[area]]),
    );

  it("moving between two Zones of the same ASM leaves the MR assigned", async () => {
    await areaWithMr("JAY", "Z_SURESH_1", "SURESH", "MR1");
    await move("JAY", "Z_SURESH_2");
    assert.deepEqual(await assignment("JAY"), { mr: people.MR1!.id, ended: false, by: null, kept: 1 });
  });

  it("moving to a Zone of a different ASM ends the assignment; the new ASM assigns their own MR", async () => {
    await move("JAY", "Z_ASM2");
    assert.deepEqual(await assignment("JAY"), { mr: people.MR1!.id, ended: true, by: people.RBM!.id, kept: 1 });

    const active = async (who: string) =>
      as(who, async (c) =>
        (await c.query("SELECT 1 FROM public.area_assignments WHERE area_id = $1 AND unassigned_at IS NULL", [ids.JAY])).rows.length,
      );
    assert.equal(await active("ASM2"), 0, "ASM2 sees JAY as needing an MR");

    // Suresh can no longer assign anyone to it; the new ASM assigns one of their own MRs.
    await assert.rejects(
      as("SURESH", (c) =>
        c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [ids.JAY, people.MR1!.id, people.SURESH!.id]),
      ),
      /row-level security/,
    );
    await assert.rejects(
      as("ASM2", (c) =>
        c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [ids.JAY, people.MR1!.id, people.ASM2!.id]),
      ),
      /row-level security/,
      "another ASM's MR cannot be assigned",
    );
    await as("ASM2", (c) =>
      c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [ids.JAY, people.MR3!.id, people.ASM2!.id]),
    );
    assert.equal(await active("ASM2"), 1);
  });

  it("ungrouping an Area back to the tray ends the assignment", async () => {
    await areaWithMr("KRM", "Z_SURESH_1", "SURESH", "MR2");
    await move("KRM", null);
    assert.deepEqual(await assignment("KRM"), { mr: people.MR2!.id, ended: true, by: people.RBM!.id, kept: 1 });
  });

  it("handing a Zone to a different ASM ends the assignments on all its Areas; a no-op update does not", async () => {
    await makeZone("Z_HAND", "SURESH");
    await areaWithMr("BSG", "Z_HAND", "SURESH", "MR1");
    await areaWithMr("JPN", "Z_HAND", "SURESH", "MR2");

    await as("RBM", (c) => c.query("UPDATE public.zones SET asm_id = $1 WHERE id = $2", [people.SURESH!.id, ids.Z_HAND]));
    assert.equal((await assignment("BSG")).ended, false, "same ASM: untouched");

    await as("RBM", (c) => c.query("UPDATE public.zones SET asm_id = $1 WHERE id = $2", [people.ASM2!.id, ids.Z_HAND]));
    for (const area of ["BSG", "JPN"]) {
      assert.deepEqual(await assignment(area), { mr: (await assignment(area)).mr, ended: true, by: people.RBM!.id, kept: 1 });
    }
  });

  it("deleting a Zone, or removing its ASM, ends the assignment (no signed session falls back to the assigner)", async () => {
    await makeZone("Z_DEL", "SURESH");
    await areaWithMr("MLS", "Z_DEL", "SURESH", "MR1");
    await owner("DELETE FROM public.zones WHERE id = $1", [ids.Z_DEL]);
    assert.deepEqual(await assignment("MLS"), { mr: people.MR1!.id, ended: true, by: people.SURESH!.id, kept: 1 });

    await makeZone("Z_NOASM", "SURESH");
    await areaWithMr("RTN", "Z_NOASM", "SURESH", "MR2");
    await owner("UPDATE public.zones SET asm_id = NULL WHERE id = $1", [ids.Z_NOASM]);
    assert.equal((await assignment("RTN")).ended, true);
  });

  it("ended assignments are kept as history, never deleted", async () => {
    const [row] = await owner<{ total: number; active: number }>(
      "SELECT count(*)::int AS total, count(*) FILTER (WHERE unassigned_at IS NULL)::int AS active FROM public.area_assignments",
    );
    // JAY (MR1 ended, MR3 active) + KRM + BSG + JPN + MLS + RTN (all ended)
    assert.deepEqual(row, { total: 7, active: 1 });
  });
});
