import "./support/quiet.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { hashPassword } from "../src/auth/password.ts";
import { seedDevMultiArea } from "../src/db/seed-dev-multi-area.ts";
import { seedDev } from "../src/db/seed-dev.ts";
import { seedTodayRoute } from "../src/db/seed-today-route.ts";
import type { DbClient } from "../src/db/types.ts";
import { createTestDatabase, type TestDatabase } from "./support/pglite.ts";

type StopRow = { id: string; sequence: number; origin: string; targets: string[] };

/**
 * The real dev seed chain on PGlite (every migration, triggers on): db:seed-dev, seed:today, then
 * seed:dev-multi-area twice. Nothing the earlier seeds created may change, and the re-run must add nothing.
 */
describe("seed:dev-multi-area (PGlite)", () => {
  let database: TestDatabase;
  let client: DbClient;
  let planId: string;
  const owner = async <T>(text: string, params: unknown[] = []) => (await database.pg.query<T>(text, params)).rows;

  const stopsOf = (id: string) =>
    owner<StopRow>(
      `SELECT s.id, s.sequence, s.origin::text AS origin,
              array_agg(coalesce(d.full_name, c.name) ORDER BY t.target_type, coalesce(d.full_name, c.name)) AS targets
       FROM public.route_plan_stops AS s
       JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
       LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
       LEFT JOIN public.chemists AS c ON c.id = t.chemist_id
       WHERE s.route_plan_id = $1
       GROUP BY s.id, s.sequence, s.origin
       ORDER BY s.sequence`,
      [id],
    );
  const passwordHashes = () => owner<{ email: string; password_hash: string }>("SELECT email, password_hash FROM public.users ORDER BY email");

  before(async () => {
    database = await createTestDatabase();
    client = await database.db.connect();
  });
  after(async () => {
    client?.release();
    await database?.close();
  });

  it("refuses to run before db:seed-dev and leaves nothing behind", async () => {
    await assert.rejects(seedDevMultiArea(client), /db:seed-dev/);
    assert.deepEqual(await owner("SELECT code FROM public.areas"), []);
  });

  it("adds DEV-TST-02 / DEV-TST-03 to the dev MR and appends one stop per Area, touching nothing else; a re-run adds nothing", async () => {
    await owner(
      `INSERT INTO public.users (full_name, email, phone, role, password_hash, must_change_password)
       VALUES ('Dev CEO', 'dev.ceo@dravya.test', '+919000000000', 'CEO', $1, false)`,
      [await hashPassword("DevCeo123456")],
    );
    await seedDev(client);
    planId = (await seedTodayRoute(client)).planId;
    const stopsBefore = await stopsOf(planId);
    assert.equal(stopsBefore.length, 5);
    const hashesBefore = await passwordHashes();
    const [base] = await owner<{ id: string }>("SELECT id FROM public.areas WHERE code = 'DEV-TST-01'");

    const first = await seedDevMultiArea(client);
    assert.deepEqual(first.heldAreaCodes, ["DEV-TST-01", "DEV-TST-02", "DEV-TST-03"]);
    assert.deepEqual(
      first.areas.map((a) => ({ code: a.code, name: a.name, area: a.area, assignment: a.assignment, micro: a.microAreas.map((m) => m.name) })),
      [
        { code: "DEV-TST-02", name: "Dev Basavanagudi", area: "created", assignment: "created", micro: ["Dev Gandhi Bazaar", "Dev Bull Temple Road"] },
        { code: "DEV-TST-03", name: "Dev Rajajinagar", area: "created", assignment: "created", micro: ["Dev 1st Block", "Dev 3rd Block"] },
      ],
    );
    assert.deepEqual(first.areas.map((a) => [a.doctors.length, a.chemists.length]), [[3, 2], [2, 1]]);
    assert.ok(first.areas.flatMap((a) => [...a.microAreas, ...a.doctors, ...a.chemists]).every((row) => row.outcome === "created"));

    assert.equal(first.route.kind, "UPDATED");
    if (first.route.kind !== "UPDATED") return;
    assert.equal(first.route.planId, planId);
    assert.deepEqual(first.route.appended.map((s) => [s.sequence, s.origin]), [[6, "ASM_PLANNED"], [7, "ASM_PLANNED"]]);
    const stopsAfter = await stopsOf(planId);
    assert.deepEqual(stopsAfter.slice(0, 5), stopsBefore, "every existing stop keeps its id, order and targets");
    assert.deepEqual(stopsAfter.slice(5).map((s) => s.targets), [["Dr. Kavya Iyengar", "Gandhi Bazaar Medicals"], ["Dr. Ramesh Gowda"]]);
    assert.deepEqual(await passwordHashes(), hashesBefore, "no password is rotated");
    const [baseStill] = await owner<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.area_assignments AS aa JOIN public.users AS u ON u.id = aa.mr_user_id WHERE aa.area_id = $1 AND aa.unassigned_at IS NULL AND u.email = 'dev.mr@dravya.test'",
      [base!.id],
    );
    assert.equal(baseStill!.n, 1, "DEV-TST-01 stays assigned");

    const doctors = await owner<{ full_name: string; category: string; is_dispensing: boolean; status: string; code: string | null; area: string; links: number }>(
      `SELECT d.full_name, d.category::text AS category, d.is_dispensing, d.status::text AS status, d.code, a.code AS area,
              (SELECT count(*)::int FROM public.doctor_chemist_links AS l WHERE l.doctor_id = d.id AND l.status <> 'REJECTED') AS links
       FROM public.doctors AS d JOIN public.micro_areas AS m ON m.id = d.micro_area_id JOIN public.areas AS a ON a.id = m.area_id
       WHERE a.code IN ('DEV-TST-02', 'DEV-TST-03')
       ORDER BY a.code, d.full_name`,
    );
    assert.equal(doctors.length, 5);
    assert.ok(doctors.every((d) => d.status === "ACTIVE" && d.code), "ACTIVE with a stamped code");
    const hegde = doctors.find((d) => d.full_name === "Dr. Suresh Hegde")!;
    assert.deepEqual([hegde.category, hegde.is_dispensing, hegde.links], ["A", true, 0], "Class A dispensing doctor with no chemists");
    assert.ok(doctors.some((d) => d.area === "DEV-TST-03" && d.category === "A"));

    const [link] = await owner<{ tier: string; status: string; distance: number; mirrored: boolean }>(
      `SELECT l.link_tier AS tier, l.status::text AS status, l.distance_meters::float8 AS distance, c.linked_doctor_id = d.id AS mirrored
       FROM public.doctor_chemist_links AS l
       JOIN public.doctors AS d ON d.id = l.doctor_id
       JOIN public.chemists AS c ON c.id = l.chemist_id
       WHERE d.full_name = 'Dr. Kavya Iyengar' AND c.name = 'Gandhi Bazaar Medicals'`,
    );
    assert.deepEqual([link!.tier, link!.status, link!.mirrored], ["PRIMARY", "ACTIVE", true]);
    assert.ok(link!.distance < 200);

    const counts = () =>
      owner<Record<string, number>>(
        `SELECT (SELECT count(*)::int FROM public.areas) AS areas,
                (SELECT count(*)::int FROM public.micro_areas) AS micro_areas,
                (SELECT count(*)::int FROM public.doctors) AS doctors,
                (SELECT count(*)::int FROM public.chemists) AS chemists,
                (SELECT count(*)::int FROM public.doctor_chemist_links) AS links,
                (SELECT count(*)::int FROM public.area_assignments) AS assignments,
                (SELECT count(*)::int FROM public.route_stop_targets) AS targets`,
      );
    const countsAfterFirst = await counts();
    assert.deepEqual([countsAfterFirst[0]!.areas, countsAfterFirst[0]!.assignments], [3, 3]);

    const second = await seedDevMultiArea(client);
    assert.ok(
      second.areas.flatMap((a) => [{ outcome: a.area }, { outcome: a.assignment }, ...a.microAreas, ...a.doctors, ...a.chemists]).every((row) => row.outcome === "verified"),
    );
    assert.equal(second.route.kind, "UPDATED");
    if (second.route.kind !== "UPDATED") return;
    assert.deepEqual(second.route.appended, []);
    assert.equal(second.route.alreadyOnRoute.length, 2);
    assert.deepEqual(await stopsOf(planId), stopsAfter);
    assert.deepEqual(await counts(), countsAfterFirst, "the re-run creates no row");
  });

  it("adds ASM_MID_DAY stops once the route is started", async () => {
    await owner("DELETE FROM public.route_plan_stops WHERE route_plan_id = $1 AND sequence > 5", [planId]);
    await owner("UPDATE public.route_plans SET route_started_at = now(), navigation_started_at = now() WHERE id = $1", [planId]);
    const result = await seedDevMultiArea(client);
    assert.equal(result.route.kind, "UPDATED");
    if (result.route.kind !== "UPDATED") return;
    assert.deepEqual(result.route.appended.map((s) => [s.sequence, s.origin]), [[6, "ASM_MID_DAY"], [7, "ASM_MID_DAY"]]);
  });
});
