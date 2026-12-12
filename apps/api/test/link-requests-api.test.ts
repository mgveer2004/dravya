import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { routeWeekStart } from "@dravya/shared";
import { createFieldHarness, northOf, PIN, type Harness, type Json } from "./support/field-harness.ts";

/**
 * Mobile Step 4.3 backend: real visit counts on doctor / chemist profiles, and the ASM-approved
 * Doctor <-> Chemist link request flow (drizzle/0013). One scenario, top to bottom, over real Express
 * HTTP against an in-memory PGlite database.
 */
describe("link requests + profile visit counts (HTTP + PGlite)", () => {
  let h: Harness;
  const call: Harness["call"] = (...args) => h.call(...args);
  const ok = (res: Parameters<Harness["ok"]>[0], status?: number) => h.ok(res, status);
  const fails = (res: Parameters<Harness["fails"]>[0], status: number, code: string) => h.fails(res, status, code);

  const create = async (kind: "doctor" | "chemist", key: string, micro: string, over: Json = {}, approve = true) => {
    const base = { micro_area_id: h.ids[micro], latitude: PIN.lat, longitude: PIN.lon, pin_accuracy_meters: 8 };
    const body: Json =
      kind === "doctor"
        ? { ...base, full_name: `Dr. Link ${key}`, clinic_name: `${key} Clinic`, facility_type: "FRONT_DOOR", ...over }
        : { ...base, name: `Link Pharmacy ${key}`, ...over };
    const entity = ok(await call("MR1", "POST", kind === "doctor" ? "/api/doctors" : "/api/chemists", body), 201)[kind] as Json;
    if (approve) ok(await call("ASM1", "POST", `/api/approvals/${kind}/${entity.id}/approve`, {}));
    h.ent[key] = entity.id as string;
    return entity.id as string;
  };

  const doctorOf = async (who: string, key: string) => ok(await call(who, "GET", `/api/doctors/${h.ent[key]}`)).doctor as Json;
  const chemistOf = async (who: string, key: string) => ok(await call(who, "GET", `/api/chemists/${h.ent[key]}`)).chemist as Json;
  const linkBody = (doctor: string, chemist: string) => ({ doctor_id: h.ent[doctor], chemist_id: h.ent[chemist] });
  const notes = async (who: string, type: string) =>
    ((ok(await call(who, "GET", "/api/notifications?limit=100")).items as Json[]).filter((n) => n.type === type));

  let seedDay = 0;
  /** One completed / attempted visit, seeded as the table owner (the sync path is covered elsewhere). */
  const seedVisit = async (
    kind: "doctor" | "chemist",
    key: string,
    opts: { status?: string; occurredAt?: string; counts?: boolean } = {},
  ) => {
    const status = opts.status ?? "ON_SITE";
    seedDay += 1;
    const date = new Date(Date.UTC(2020, 0, 1 + seedDay)).toISOString().slice(0, 10);
    const [plan] = await h.owner<{ id: string }>(
      `INSERT INTO public.route_plans (mr_user_id, planned_by, plan_date, week_start_date, day_type, status, published_at)
       VALUES ($1, $2, $3::date, $4::date, 'WORKDAY', 'PUBLISHED', now()) RETURNING id`,
      [h.uid("MR1"), h.uid("ASM1"), date, routeWeekStart(date)],
    );
    const [stop] = await h.owner<{ id: string }>(
      `INSERT INTO public.route_plan_stops (route_plan_id, sequence, origin, added_by, deviation_status)
       VALUES ($1, 1, $2::public.stop_origin, $3, $4::public.deviation_status) RETURNING id`,
      opts.counts === false
        ? [plan!.id, "MR_AD_HOC", h.uid("MR1"), "UNAPPROVED_DEVIATION"]
        : [plan!.id, "ASM_PLANNED", h.uid("ASM1"), null],
    );
    const [target] = await h.owner<{ id: string }>(
      `INSERT INTO public.route_stop_targets (route_plan_stop_id, target_type, doctor_id, chemist_id)
       VALUES ($1, $2::public.target_type, $3, $4) RETURNING id`,
      [stop!.id, kind === "doctor" ? "DOCTOR" : "CHEMIST", kind === "doctor" ? h.ent[key] : null, kind === "chemist" ? h.ent[key] : null],
    );
    await h.owner(
      `INSERT INTO public.visits
         (client_uuid, mr_user_id, route_plan_id, route_plan_stop_id, route_stop_target_id, target_type, doctor_id, chemist_id,
          status, met, did_not_meet_reason, occurred_at, counts_toward_kpi,
          sniper_latitude, sniper_longitude, sniper_accuracy_meters, sniper_distance_meters,
          watermark_latitude, watermark_longitude, watermark_accuracy_meters, watermark_captured_at)
       VALUES ($1, $2, $3, $4, $5, $6::public.target_type, $7, $8, $9, $10, $11, ${opts.occurredAt ?? "now()"}, $12,
               $13, $14, $15, $16, $17, $18, $19, $20)`,
      [
        randomUUID(), h.uid("MR1"), plan!.id, stop!.id, target!.id, kind === "doctor" ? "DOCTOR" : "CHEMIST",
        kind === "doctor" ? h.ent[key] : null, kind === "chemist" ? h.ent[key] : null,
        status, status !== "DID_NOT_MEET", status === "DID_NOT_MEET" ? "Not available" : null, opts.counts ?? true,
        status === "ON_SITE" || status === "DID_NOT_MEET" ? PIN.lat : null, status === "ON_SITE" || status === "DID_NOT_MEET" ? PIN.lon : null,
        status === "ON_SITE" || status === "DID_NOT_MEET" ? 10 : null, status === "ON_SITE" || status === "DID_NOT_MEET" ? 0 : null,
        status === "SUBMITTED_VIA_WATERMARK" ? PIN.lat : null, status === "SUBMITTED_VIA_WATERMARK" ? PIN.lon : null,
        status === "SUBMITTED_VIA_WATERMARK" ? 12 : null, status === "SUBMITTED_VIA_WATERMARK" ? new Date().toISOString() : null,
      ],
    );
  };

  // IST calendar-month boundary expressed in SQL, exactly as the API computes it.
  const MONTH_START = "(date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')";

  before(async () => {
    h = await createFieldHarness();
    // MR1 gets a second Area in the same Zone / City (a multi-Area MR) so cross-Area requests can be refused.
    const [a1] = await h.owner<{ city_id: string; zone_id: string }>("SELECT city_id, zone_id FROM public.areas WHERE id = $1", [h.ids.BLR_A1]);
    const [area] = await h.owner<{ id: string }>(
      `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, created_by)
       VALUES ($1, $2, 'Bengaluru HSR', 'BLR-HSR-01', 'HSR', 1, $3) RETURNING id`,
      [a1!.city_id, a1!.zone_id, h.uid("RBM1")],
    );
    h.ids.BLR_A3 = area!.id;
    const [micro] = await h.owner<{ id: string }>("INSERT INTO public.micro_areas (area_id, name, created_by) VALUES ($1, 'HSR Layout', $2) RETURNING id", [area!.id, h.uid("RBM1")]);
    h.ids.BLR_A3_M1 = micro!.id;
    await h.as("ASM1", (c) => c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [area!.id, h.uid("MR1"), h.uid("ASM1")]));
  });

  after(async () => {
    await h?.close();
  });

  it("returns real IST-month and all-time visit counts plus the stored contact / facility fields on doctor and chemist profiles", async () => {
    await create("doctor", "VcDoc", "BLR_A1_M1", {
      specialty: "Cardiologist", category: "A", phone: "9845012345", address: "12, 4th Block, Jayanagar", timings: "10-2",
    });
    await create("chemist", "VcChem", "BLR_A1_M1", { owner_name: "R. Rao", phone: "9845099999", address: "Shop 3, 4th Block" });

    // Brand new: zero, never null.
    let doctor = await doctorOf("MR1", "VcDoc");
    assert.equal(doctor.visits_this_month, 0);
    assert.equal(doctor.total_career_visits, 0);
    assert.equal(doctor.last_visited_at, null, "never visited");

    await seedVisit("doctor", "VcDoc", { occurredAt: `${MONTH_START} - interval '1 second'` }); // last instant of last month: career only
    const careerOnly = await doctorOf("MR1", "VcDoc");
    const [lastMonth] = await h.owner<{ at: Date }>(`SELECT ${MONTH_START} - interval '1 second' AS at`);
    assert.equal(careerOnly.last_visited_at, lastMonth!.at.toISOString(), "the latest KPI visit, as an ISO timestamp");

    await seedVisit("doctor", "VcDoc"); // now
    await seedVisit("doctor", "VcDoc", { status: "SUBMITTED_VIA_WATERMARK" }); // now
    await seedVisit("doctor", "VcDoc", { occurredAt: MONTH_START }); // first instant of the IST month: this month
    await seedVisit("doctor", "VcDoc", { status: "DID_NOT_MEET", occurredAt: "now() + interval '1 minute'" }); // never met: excluded
    await seedVisit("doctor", "VcDoc", { counts: false, occurredAt: "now() + interval '1 minute'" }); // ad-hoc (unapproved) stop: excluded

    doctor = await doctorOf("MR1", "VcDoc");
    assert.equal(doctor.visits_this_month, 3);
    assert.equal(doctor.total_career_visits, 4);
    assert.ok(Date.parse(doctor.last_visited_at) <= Date.now() + 5_000, "missed and unapproved visits never move Last Visited");
    assert.ok(Date.now() - Date.parse(doctor.last_visited_at) < 60_000);
    assert.equal(doctor.specialty, "Cardiologist");
    assert.equal(doctor.category, "A");
    assert.equal(doctor.facility_type, "FRONT_DOOR");
    assert.equal(doctor.clinic_name, "VcDoc Clinic");
    assert.equal(doctor.phone, "9845012345");
    assert.equal(doctor.address, "12, 4th Block, Jayanagar");
    assert.deepEqual(doctor.pending_link_requests, []);

    await seedVisit("chemist", "VcChem");
    await seedVisit("chemist", "VcChem", { occurredAt: `${MONTH_START} - interval '40 days'` });
    const chemist = await chemistOf("MR1", "VcChem");
    assert.equal(chemist.visits_this_month, 1);
    assert.equal(chemist.total_career_visits, 2);
    assert.ok(Date.now() - Date.parse(chemist.last_visited_at) < 60_000);
    assert.equal(chemist.phone, "9845099999");
    assert.equal(chemist.owner_name, "R. Rao");
    assert.equal(chemist.address, "Shop 3, 4th Block");
    assert.equal(chemist.customer_status, "NEW");
    assert.deepEqual(chemist.pending_link_requests, []);

    // The list projection carries the same counts (one query, no N+1 endpoint needed by the Directory).
    const listed = (ok(await call("MR1", "GET", "/api/doctors?limit=100")).items as Json[]).find((d) => d.id === h.ent.VcDoc)!;
    assert.equal(listed.visits_this_month, 3);
    assert.equal(listed.total_career_visits, 4);
    assert.equal(listed.last_visited_at, doctor.last_visited_at);
  });

  it("MR files a link request: stored PENDING_APPROVAL, never links directly, ASM notified, shown on both profiles", async () => {
    await create("doctor", "LkDoc", "BLR_A1_M1", { specialty: "General Physician" });
    await create("chemist", "LkChem1", "BLR_A1_M1");
    await create("chemist", "LkChem2", "BLR_A1_M1");
    await create("chemist", "LkChem3", "BLR_A1_M1");

    const created = ok(await call("MR1", "POST", "/api/link-requests", linkBody("LkDoc", "LkChem1")), 201).link_request as Json;
    assert.equal(created.status, "PENDING_APPROVAL");
    assert.equal(created.doctor.id, h.ent.LkDoc);
    assert.equal(created.chemist.id, h.ent.LkChem1);
    assert.equal(created.requested_by.id, h.uid("MR1"));
    assert.equal(created.area.code, "BLR-JAY-01");
    assert.equal(created.decided_at, null);
    h.ent.REQ1 = created.id as string;

    // Nothing is linked until the ASM decides.
    assert.equal((await chemistOf("MR1", "LkChem1")).linked_doctor, null);
    const doctorProfile = await doctorOf("MR1", "LkDoc");
    assert.equal(doctorProfile.pending_link_requests.length, 1);
    assert.deepEqual(doctorProfile.pending_link_requests[0].chemist, { id: h.ent.LkChem1, name: "Link Pharmacy LkChem1" });
    const chemistProfile = await chemistOf("MR1", "LkChem1");
    assert.equal(chemistProfile.pending_link_requests.length, 1);
    assert.deepEqual(chemistProfile.pending_link_requests[0].doctor, { id: h.ent.LkDoc, name: "Dr. Link LkDoc" });

    // The ASM is told; their queue lists it.
    const [note] = await notes("ASM1", "ENTITY_LINK_REQUESTED");
    assert.equal(note!.metadata.link_request_id, created.id);
    const queue = ok(await call("ASM1", "GET", "/api/link-requests?status=PENDING_APPROVAL")).items as Json[];
    assert.deepEqual(queue.map((r) => r.id), [created.id]);

    // Visibility: the requester's chain only. An MR of another ASM / the same ASM's other MR see nothing.
    assert.equal((ok(await call("MR3", "GET", "/api/link-requests")).items as Json[]).length, 0);
    assert.equal((ok(await call("MR2", "GET", "/api/link-requests")).items as Json[]).length, 0);
    assert.equal((ok(await call("ASM2", "GET", "/api/link-requests")).items as Json[]).length, 0);
    assert.equal((ok(await call("RBM1", "GET", "/api/link-requests")).items as Json[]).length, 1);
    assert.equal((ok(await call("CEO", "GET", "/api/link-requests")).items as Json[]).length, 1);
    // MR3 never sees MR1's pending request on a doctor profile either (and cannot even read the doctor).
    fails(await call("MR3", "GET", `/api/doctors/${h.ent.LkDoc}`), 404, "DOCTOR_NOT_FOUND");
  });

  it("refuses bad requests with stable codes: duplicates, mass assignment, role, territory, status, Area, tiers, range and dispensing", async () => {
    // One open request per pair; a chemist may serve several doctors, so another doctor's request is fine.
    fails(await call("MR1", "POST", "/api/link-requests", linkBody("LkDoc", "LkChem1")), 409, "LINK_REQUEST_ALREADY_PENDING");
    await create("doctor", "LkDoc2", "BLR_A1_M1");
    const multi = ok(await call("MR1", "POST", "/api/link-requests", linkBody("LkDoc2", "LkChem1")), 201).link_request as Json;
    assert.equal(multi.link_tier, "SECONDARY", "the tier defaults to SECONDARY");
    assert.equal(multi.distance_meters, 0, "the database measures the distance");
    h.ent.REQ_MULTI = multi.id as string;

    // Strict body: protected columns are unknown keys; the tier is a closed enum.
    for (const extra of [{ status: "APPROVED" }, { requested_by: h.uid("MR2") }, { decided_by: h.uid("ASM1") }, { distance_meters: 5 }, { link_tier: "GOLD" }]) {
      fails(await call("MR1", "POST", "/api/link-requests", { ...linkBody("LkDoc", "LkChem2"), ...extra }), 400, "VALIDATION_ERROR");
    }
    fails(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.LkDoc }), 400, "VALIDATION_ERROR");

    // Only MRs file requests; everyone must authenticate.
    fails(await call("ASM1", "POST", "/api/link-requests", linkBody("LkDoc", "LkChem2")), 403, "FORBIDDEN");
    fails(await call(null, "POST", "/api/link-requests", linkBody("LkDoc", "LkChem2")), 401, "UNAUTHORIZED");

    // An MR outside the territory cannot even tell the entities exist.
    fails(await call("MR3", "POST", "/api/link-requests", linkBody("LkDoc", "LkChem2")), 404, "DOCTOR_NOT_FOUND");
    fails(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.LkDoc, chemist_id: h.ent.Cj1 }), 404, "CHEMIST_NOT_FOUND");

    // Both must be ACTIVE (approved).
    await create("doctor", "PendDoc", "BLR_A1_M1", {}, false);
    fails(await call("MR1", "POST", "/api/link-requests", linkBody("PendDoc", "LkChem2")), 409, "ENTITY_NOT_ACTIVE");

    // Same Area only, even for an MR assigned to both.
    await create("chemist", "OtherAreaChem", "BLR_A3_M1");
    fails(await call("MR1", "POST", "/api/link-requests", linkBody("LkDoc", "OtherAreaChem")), 409, "AREA_MISMATCH");

    // An already linked pair is refused; Dlinked already holds an ACTIVE PRIMARY (Clnk), so a second PRIMARY is too.
    fails(await call("MR1", "POST", "/api/link-requests", linkBody("Dlinked", "Clnk")), 409, "ALREADY_LINKED");
    fails(await call("MR1", "POST", "/api/link-requests", { ...linkBody("Dlinked", "LkChem3"), link_tier: "PRIMARY" }), 409, "PRIMARY_CHEMIST_ALREADY_SET");

    // (An ACTIVE dispensing doctor may receive a request; see entity-profiles-links-api.test.ts, drizzle/0016.)

    // <= 200 m between the two pins, for every tier.
    await create("chemist", "FarChem", "BLR_A1_M1", { latitude: northOf(PIN.lat, 230) });
    for (const link_tier of ["PRIMARY", "SECONDARY", "TERRITORY"]) {
      fails(await call("MR1", "POST", "/api/link-requests", { ...linkBody("LkDoc", "FarChem"), link_tier }), 400, "LINK_OUT_OF_RANGE");
    }
  });

  it("the database refuses forged writes even from raw SQL as the request role", async () => {
    const forged = (sql: string, params: unknown[], who = "MR1") => h.as(who, (c) => c.query(sql, params));
    const insert = "INSERT INTO public.entity_link_requests (doctor_id, chemist_id, requested_by) VALUES ($1, $2, $3)";

    // Cannot name a status, a decision, a distance or another requester.
    await h.dbRejects(forged("INSERT INTO public.entity_link_requests (doctor_id, chemist_id, requested_by, status) VALUES ($1, $2, $3, 'APPROVED')", [h.ent.LkDoc, h.ent.LkChem2, h.uid("MR1")]), "42501", /permission denied/i);
    await h.dbRejects(forged("INSERT INTO public.entity_link_requests (doctor_id, chemist_id, requested_by, distance_meters) VALUES ($1, $2, $3, 1)", [h.ent.LkDoc, h.ent.FarChem, h.uid("MR1")]), "42501", /permission denied/i);
    await h.dbRejects(forged(insert, [h.ent.LkDoc, h.ent.LkChem2, h.uid("MR2")]), "42501", /row-level security/i);
    // Cross-Area, pending and already-linked pairs fail the policy too.
    await h.dbRejects(forged(insert, [h.ent.LkDoc, h.ent.OtherAreaChem, h.uid("MR1")]), "42501", /row-level security/i);
    await h.dbRejects(forged(insert, [h.ent.PendDoc, h.ent.LkChem2, h.uid("MR1")]), "42501", /row-level security/i);
    await h.dbRejects(forged(insert, [h.ent.Dlinked, h.ent.Clnk, h.uid("MR1")]), "42501", /row-level security/i);
    // An out-of-range pair is measured by the database and refused by the distance CHECK.
    await h.dbRejects(forged(insert, [h.ent.LkDoc, h.ent.FarChem, h.uid("MR1")]), "23514", /entity_link_requests_distance_range/);
    // A manager cannot file requests, and an MR out of territory cannot either.
    await h.dbRejects(forged(insert, [h.ent.LkDoc, h.ent.LkChem2, h.uid("ASM1")], "ASM1"), "42501", /row-level security/i);
    await h.dbRejects(forged(insert, [h.ent.LkDoc, h.ent.LkChem2, h.uid("MR3")], "MR3"), "42501", /row-level security/i);

    // An MR can never decide, edit or delete a request (no privilege at all on the decision columns' rows).
    const [pending] = await h.owner<{ id: string }>("SELECT id FROM public.entity_link_requests WHERE id = $1", [h.ent.REQ1]);
    const updated = await forged("UPDATE public.entity_link_requests SET status = 'APPROVED', decided_by = $2, decided_at = now() WHERE id = $1", [pending!.id, h.uid("MR1")]);
    assert.equal(updated.rowCount, 0);
    await h.dbRejects(forged("UPDATE public.entity_link_requests SET chemist_id = $2 WHERE id = $1", [pending!.id, h.ent.LkChem2]), "42501", /permission denied/i);
    await h.dbRejects(forged("DELETE FROM public.entity_link_requests WHERE id = $1", [pending!.id]), "42501", /permission denied/i);
    // Another ASM cannot decide it either (the row is invisible to them).
    const other = await forged("UPDATE public.entity_link_requests SET status = 'APPROVED', decided_by = $2, decided_at = now() WHERE id = $1", [pending!.id, h.uid("ASM2")], "ASM2");
    assert.equal(other.rowCount, 0);

    assert.equal((await h.owner<{ s: string }>("SELECT status AS s FROM public.entity_link_requests WHERE id = $1", [pending!.id]))[0]!.s, "PENDING_APPROVAL");
    const [privs] = await h.owner<Record<string, boolean>>(
      `SELECT has_table_privilege('app_reporting', 'public.entity_link_requests', 'SELECT') AS reporting,
              has_table_privilege('app_import_matcher', 'public.entity_link_requests', 'SELECT') AS matcher,
              (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'public.entity_link_requests'::regclass) AS forced`,
    );
    assert.deepEqual(privs, { reporting: false, matcher: false, forced: true });
  });

  it("ASM approval writes an ACTIVE doctor_chemist_links row atomically, audits it, notifies the MR and cannot be replayed", async () => {
    // Only the MR's own direct ASM decides.
    fails(await call("MR1", "POST", `/api/link-requests/${h.ent.REQ1}/approve`, {}), 403, "FORBIDDEN");
    fails(await call("RBM1", "POST", `/api/link-requests/${h.ent.REQ1}/approve`, {}), 403, "FORBIDDEN");
    fails(await call("ASM2", "POST", `/api/link-requests/${h.ent.REQ1}/approve`, {}), 404, "LINK_REQUEST_NOT_FOUND");
    fails(await call("ASM1", "POST", `/api/link-requests/${h.ent.REQ1}/approve`, { status: "APPROVED" }), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "POST", `/api/link-requests/${randomUUID()}/approve`, {}), 404, "LINK_REQUEST_NOT_FOUND");

    const approved = ok(await call("ASM1", "POST", `/api/link-requests/${h.ent.REQ1}/approve`, {})).link_request as Json;
    assert.equal(approved.status, "APPROVED");
    assert.ok(approved.decided_at);

    const chemist = await chemistOf("MR1", "LkChem1");
    assert.deepEqual(chemist.linked_doctor, { id: h.ent.LkDoc, code: (await doctorOf("MR1", "LkDoc")).code, full_name: "Dr. Link LkDoc" });
    assert.deepEqual(
      chemist.linked_doctors.map((l: Json) => [l.doctor.id, l.link_tier, l.status, l.distance_meters]),
      [[h.ent.LkDoc, "SECONDARY", "ACTIVE", 0]],
    );
    assert.deepEqual(chemist.pending_link_requests.map((r: Json) => r.doctor.id), [h.ent.LkDoc2], "only the other doctor's request is still open");
    assert.deepEqual((await doctorOf("MR1", "LkDoc")).pending_link_requests, []);
    const [row] = await h.owner<Json>("SELECT status, link_tier, requested_by, approved_by FROM public.doctor_chemist_links WHERE doctor_id = $1 AND chemist_id = $2", [h.ent.LkDoc, h.ent.LkChem1]);
    assert.deepEqual(row, { status: "ACTIVE", link_tier: "SECONDARY", requested_by: h.uid("MR1"), approved_by: h.uid("ASM1") });

    const [log] = await h.owner<Json>(
      "SELECT action::text AS action, previous_values, new_values, actor_user_id FROM public.entity_approval_logs WHERE chemist_id = $1 AND action = 'CHEMIST_RELINKED'",
      [h.ent.LkChem1],
    );
    assert.equal(log!.actor_user_id, h.uid("ASM1"));
    assert.deepEqual(log!.new_values, { linked_doctor_id: h.ent.LkDoc, link_tier: "SECONDARY" });
    const [stamp] = await h.owner<Json>("SELECT decided_by FROM public.entity_link_requests WHERE id = $1", [h.ent.REQ1]);
    assert.equal(stamp!.decided_by, h.uid("ASM1"));

    assert.equal((await notes("MR1", "ENTITY_LINK_APPROVED")).length, 1);
    fails(await call("ASM1", "POST", `/api/link-requests/${h.ent.REQ1}/approve`, {}), 409, "NOT_PENDING_APPROVAL");
    fails(await call("ASM1", "POST", `/api/link-requests/${h.ent.REQ1}/reject`, { reason: "too late" }), 409, "NOT_PENDING_APPROVAL");

    // Many-to-many: the same chemist now also serves LkDoc2; the legacy mirror keeps its first (oldest) doctor.
    ok(await call("ASM1", "POST", `/api/link-requests/${h.ent.REQ_MULTI}/approve`, {}));
    const shared = await chemistOf("MR1", "LkChem1");
    assert.deepEqual(shared.linked_doctors.map((l: Json) => l.doctor.id), [h.ent.LkDoc, h.ent.LkDoc2]);
    assert.equal(shared.linked_doctor.id, h.ent.LkDoc);
    assert.deepEqual((await doctorOf("MR1", "LkDoc2")).linked_chemists.map((l: Json) => l.chemist.id), [h.ent.LkChem1]);
    fails(await call("MR1", "POST", "/api/link-requests", linkBody("LkDoc", "LkChem1")), 409, "ALREADY_LINKED");
  });

  it("rejection needs a reason, links nothing, frees the slot, and a doctor gains additional chemists sorted by tier", async () => {
    const created = ok(await call("MR1", "POST", "/api/link-requests", linkBody("LkDoc", "LkChem2")), 201).link_request as Json;
    fails(await call("ASM1", "POST", `/api/link-requests/${created.id}/reject`, {}), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "POST", `/api/link-requests/${created.id}/reject`, { reason: "x" }), 400, "VALIDATION_ERROR");
    fails(await call("ASM2", "POST", `/api/link-requests/${created.id}/reject`, { reason: "not mine" }), 404, "LINK_REQUEST_NOT_FOUND");

    const rejected = ok(await call("ASM1", "POST", `/api/link-requests/${created.id}/reject`, { reason: "Wrong pharmacy" })).link_request as Json;
    assert.equal(rejected.status, "REJECTED");
    assert.equal(rejected.rejection_reason, "Wrong pharmacy");
    assert.equal((await chemistOf("MR1", "LkChem2")).linked_doctor, null);
    assert.deepEqual((await chemistOf("MR1", "LkChem2")).linked_doctors, []);
    assert.deepEqual((await chemistOf("MR1", "LkChem2")).pending_link_requests, []);
    const [rejectedNote] = await notes("MR1", "ENTITY_LINK_REJECTED");
    assert.match(rejectedNote!.body as string, /Wrong pharmacy/);

    // The slot is free again; this time as PRIMARY and approved, so LkDoc's chemists list PRIMARY first.
    const again = ok(await call("MR1", "POST", "/api/link-requests", { ...linkBody("LkDoc", "LkChem2"), link_tier: "PRIMARY" }), 201).link_request as Json;
    ok(await call("ASM1", "POST", `/api/link-requests/${again.id}/approve`, {}));
    const doctor = await doctorOf("MR1", "LkDoc");
    assert.deepEqual(
      doctor.linked_chemists.map((l: Json) => [l.chemist.id, l.link_tier]),
      [[h.ent.LkChem2, "PRIMARY"], [h.ent.LkChem1, "SECONDARY"]],
    );

    // History is filterable and keyset-paginated.
    const all = ok(await call("ASM1", "GET", "/api/link-requests?limit=2")).items as Json[];
    assert.equal(all.length, 2);
    const next = ok(await call("ASM1", "GET", "/api/link-requests?limit=1"));
    assert.equal(next.items.length, 1);
    assert.ok(next.next_cursor);
    assert.equal((ok(await call("ASM1", "GET", "/api/link-requests?status=REJECTED")).items as Json[]).length, 1);
    fails(await call("ASM1", "GET", "/api/link-requests?limit=101"), 400, "VALIDATION_ERROR");
  });

  it("approval revalidates the world: a pair linked or a Primary chosen meanwhile keeps the request pending and links nothing", async () => {
    const created = ok(await call("MR1", "POST", "/api/link-requests", linkBody("LkDoc2", "LkChem3")), 201).link_request as Json;
    // Linked behind the MR's back (e.g. an ASM edit): the owner stands in for any other writer.
    await h.owner(
      "INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, status, approved_by, approved_at) VALUES ($1, $2, 'TERRITORY', 'ACTIVE', $3, now())",
      [h.ent.LkDoc2, h.ent.LkChem3, h.uid("ASM1")],
    );
    fails(await call("ASM1", "POST", `/api/link-requests/${created.id}/approve`, {}), 409, "ALREADY_LINKED");
    const [row] = await h.owner<Json>("SELECT status, decided_by FROM public.entity_link_requests WHERE id = $1", [created.id]);
    assert.deepEqual({ status: row!.status, decided_by: row!.decided_by }, { status: "PENDING_APPROVAL", decided_by: null });
    ok(await call("ASM1", "POST", `/api/link-requests/${created.id}/reject`, { reason: "Already linked" }));

    // A PRIMARY request whose doctor got a Primary meanwhile cannot become a second ACTIVE PRIMARY.
    const primary = ok(await call("MR1", "POST", "/api/link-requests", { ...linkBody("LkDoc2", "LkChem2"), link_tier: "PRIMARY" }), 201).link_request as Json;
    await h.owner("UPDATE public.doctor_chemist_links SET link_tier = 'PRIMARY' WHERE doctor_id = $1 AND chemist_id = $2", [h.ent.LkDoc2, h.ent.LkChem3]);
    fails(await call("ASM1", "POST", `/api/link-requests/${primary.id}/approve`, {}), 409, "PRIMARY_CHEMIST_ALREADY_SET");
    ok(await call("ASM1", "POST", `/api/link-requests/${primary.id}/reject`, { reason: "Primary already chosen" }));
  });

  it("migrations 0013 + 0014 + 0016 are idempotent: re-running every statement on a migrated database succeeds", async () => {
    for (const file of ["0013_entity_link_requests.sql", "0014_entity_profiles_and_tiered_links.sql", "0016_link_pin_moves_and_dispensing_links.sql"]) {
      const sql = readFileSync(new URL(`../drizzle/${file}`, import.meta.url), "utf8");
      for (const [index, statement] of sql.split("--> statement-breakpoint").entries()) {
        if (!statement.trim()) continue;
        try {
          await h.database.pg.exec(statement);
        } catch (err) {
          assert.fail(`${file} statement #${index} is not re-runnable: ${(err as Error).message}`);
        }
      }
    }
    const [policies] = await h.owner<{ n: string }>("SELECT count(*)::text AS n FROM pg_policies WHERE tablename = 'entity_link_requests'");
    assert.equal(policies!.n, "5");
    const [triggers] = await h.owner<{ t: string }>("SELECT count(*)::text AS t FROM pg_trigger WHERE tgrelid = 'public.entity_link_requests'::regclass AND NOT tgisinternal");
    assert.equal(triggers!.t, "3", "notify (0013) + measure (0014) + clear dispensing on approval (0016)");
    const [linkPolicies] = await h.owner<{ n: string }>("SELECT count(*)::text AS n FROM pg_policies WHERE tablename = 'doctor_chemist_links'");
    assert.equal(linkPolicies!.n, "6");
    const [indexes] = await h.owner<{ n: string }>("SELECT count(*)::text AS n FROM pg_indexes WHERE indexname = 'entity_link_requests_one_pending_per_chemist'");
    assert.equal(indexes!.n, "0", "a chemist may hold open requests for several doctors");
  });
});
