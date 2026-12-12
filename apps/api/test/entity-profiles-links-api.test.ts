import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { PushMessage } from "../src/services/push.ts";
import { createFieldHarness, northOf, type Harness, type Json, type PgErr } from "./support/field-harness.ts";

/**
 * Directory & Add-Entity backend (drizzle/0014): 5-section profiles, the pin as the exact <= 20 m live fix (no
 * dragging), select-only specialty, server-measured nearby duplicates, client_uuid idempotency, Main Gate joins, dispensing
 * doctors, the many-to-many PRIMARY / SECONDARY / TERRITORY link table (<= 200 m for every tier, one ACTIVE
 * PRIMARY per doctor) and the RBM push on ASM approval. Real Express HTTP against an in-memory PGlite database.
 */
describe("entity profiles + tiered doctor-chemist links (HTTP + PGlite)", () => {
  let h: Harness;
  const call: Harness["call"] = (...args) => h.call(...args);
  const ok = (res: Parameters<Harness["ok"]>[0], status?: number) => h.ok(res, status);
  const fails = (res: Parameters<Harness["fails"]>[0], status: number, code: string) => h.fails(res, status, code);

  /** A quiet corner of BLR Area 1, far from the harness's shared PIN cluster. */
  const P0 = { lat: 12.95, lon: 77.58 };
  const TIERS = ["PRIMARY", "SECONDARY", "TERRITORY"] as const;
  const PUSH_TOKEN = "ExponentPushToken[rbm1-device]";

  const sent: Array<{ message: PushMessage; signal: AbortSignal }> = [];
  let pushFailure: string | null = null;

  /** A pin `meters` north of P0 whose live fix of `accuracy` was taken `drift` metres south of it (0 = a valid live pin). */
  const pinAt = (meters: number, drift = 0, accuracy = 8): Json => ({
    latitude: northOf(P0.lat, meters),
    longitude: P0.lon,
    pin_accuracy_meters: accuracy,
    gps_anchor_lat: northOf(P0.lat, meters - drift),
    gps_anchor_lng: P0.lon,
    gps_accuracy_meters: accuracy,
  });
  const doctorBody = (key: string, meters: number, over: Json = {}): Json => ({
    micro_area_id: h.ids.M2,
    full_name: `Dr. Tier ${key}`,
    clinic_name: `${key} Clinic`,
    facility_type: "FRONT_DOOR",
    ...pinAt(meters),
    ...over,
  });
  const chemistBody = (key: string, meters: number, over: Json = {}): Json => ({
    micro_area_id: h.ids.M2,
    name: `Tier Pharmacy ${key}`,
    ...pinAt(meters),
    ...over,
  });

  const approve = async (kind: "doctor" | "chemist", id: string, who = "ASM1") =>
    ok(await call(who, "POST", `/api/approvals/${kind}/${id}/approve`, {}));
  const createDoctor = async (key: string, meters: number, over: Json = {}, approved = true, who = "MR1") => {
    const doctor = ok(await call(who, "POST", "/api/doctors", doctorBody(key, meters, over)), 201).doctor as Json;
    if (approved) await approve("doctor", doctor.id, who === "ASM1" ? "RBM1" : "ASM1");
    h.ent[key] = doctor.id as string;
    return doctor;
  };
  const createChemist = async (key: string, meters: number, over: Json = {}, approved = true) => {
    const chemist = ok(await call("MR1", "POST", "/api/chemists", chemistBody(key, meters, over)), 201).chemist as Json;
    if (approved) await approve("chemist", chemist.id);
    h.ent[key] = chemist.id as string;
    return chemist;
  };
  const doctorOf = async (key: string, who = "MR1") => ok(await call(who, "GET", `/api/doctors/${h.ent[key]}`)).doctor as Json;
  const chemistOf = async (key: string, who = "MR1") => ok(await call(who, "GET", `/api/chemists/${h.ent[key]}`)).chemist as Json;
  const linkRow = async (doctor: string, chemist: string) =>
    (await h.owner<{ link_tier: string; status: string; distance_meters: number; approved_by: string | null }>(
      `SELECT link_tier, status, distance_meters, approved_by FROM public.doctor_chemist_links
       WHERE doctor_id = $1 AND chemist_id = $2 ORDER BY created_at DESC LIMIT 1`,
      [h.ent[doctor], h.ent[chemist]],
    ))[0];
  const pushLogOf = async (entityId: string) =>
    h.owner<{ recipient_user_id: string; status: string; notification_type: string; expo_ticket_id: string | null; error_message: string | null }>(
      `SELECT recipient_user_id, status::text AS status, notification_type, expo_ticket_id, error_message
       FROM public.notification_log WHERE channel = 'EXPO_PUSH' AND payload->>'entity_id' = $1`,
      [entityId],
    );
  const near = (actual: number, expected: number, tolerance = 0.5) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

  before(async () => {
    h = await createFieldHarness({
      pushSender: async (message, signal) => {
        sent.push({ message, signal });
        if (pushFailure) throw Object.assign(new Error("push failed"), { name: pushFailure });
        return `ticket-${sent.length}`;
      },
    });
    // Two fresh Micro-Areas inside MR1's Area, and a second Area for MR1 so cross-Area links can be refused.
    for (const key of ["M2", "M3"]) {
      const [micro] = await h.owner<{ id: string }>(
        "INSERT INTO public.micro_areas (area_id, name, created_by) VALUES ($1, $2, $3) RETURNING id",
        [h.ids.BLR_A1, `Tier Block ${key}`, h.uid("RBM1")],
      );
      h.ids[key] = micro!.id;
    }
    const [a1] = await h.owner<{ city_id: string; zone_id: string }>("SELECT city_id, zone_id FROM public.areas WHERE id = $1", [h.ids.BLR_A1]);
    const [area] = await h.owner<{ id: string }>(
      `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, created_by)
       VALUES ($1, $2, 'Bengaluru BTM', 'BLR-BTM-01', 'BTM', 1, $3) RETURNING id`,
      [a1!.city_id, a1!.zone_id, h.uid("RBM1")],
    );
    const [micro] = await h.owner<{ id: string }>("INSERT INTO public.micro_areas (area_id, name, created_by) VALUES ($1, 'BTM 2nd Stage', $2) RETURNING id", [area!.id, h.uid("RBM1")]);
    h.ids.OTHER_AREA_M1 = micro!.id;
    await h.as("ASM1", (c) => c.query("INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by) VALUES ($1, $2, $3)", [area!.id, h.uid("MR1"), h.uid("ASM1")]));
  });

  after(async () => {
    await h?.close();
  });

  it("stores the full 5-section doctor and chemist profile with the raw GPS anchor and a server-measured nearby duplicate", async () => {
    const doctor = await createDoctor("DAnchor", 0, {
      ...pinAt(0, 0, 12),
      gender: "FEMALE",
      qualification: "MD",
      specialty: "Cardiologist",
      medical_reg_number: "KMC-55231",
      is_dispensing: false,
      opd_window: "EVENING",
      phone: "9845011111",
      whatsapp_number: "+919845011111",
      email: "dr.anchor@example.com",
      address: "1st floor, above Axis Bank, MG Road",
    }, false);
    assert.equal(doctor.status, "PENDING_APPROVAL");
    assert.equal(doctor.code, null);
    assert.equal(doctor.gender, "FEMALE");
    assert.equal(doctor.qualification, "MD");
    assert.equal(doctor.medical_reg_number, "KMC-55231");
    assert.equal(doctor.is_dispensing, false);
    assert.equal(doctor.opd_window, "EVENING");
    assert.equal(doctor.whatsapp_number, "+919845011111");
    assert.equal(doctor.email, "dr.anchor@example.com");
    assert.equal(doctor.address, "1st floor, above Axis Bank, MG Road");
    assert.equal(doctor.latitude, P0.lat);
    assert.equal(doctor.gps_anchor_lat, P0.lat, "the stored anchor is the live fix the pin was dropped on");
    assert.equal(doctor.gps_anchor_lng, P0.lon);
    assert.equal(doctor.gps_accuracy_meters, 12);
    assert.equal(doctor.nearest_duplicate_distance_m, null, "nothing else in this Micro-Area yet");
    assert.deepEqual(doctor.linked_chemists, []);

    // A second clinic 40 m away is flagged for the ASM; one 150 m away is not a duplicate candidate.
    const nearby = await createDoctor("DNear", 40, {}, false);
    near(nearby.nearest_duplicate_distance_m, 40);
    const far = await createDoctor("DFar", 150, {}, false);
    assert.equal(far.nearest_duplicate_distance_m, null);

    const queue = ok(await call("ASM1", "GET", "/api/approvals?entityType=doctor&limit=100")).items as Json[];
    const queued = queue.find((item) => item.id === nearby.id)!;
    near(queued.nearest_duplicate_distance_m, 40);
    assert.equal(queued.pending_link_count, 0);
    assert.equal(queue.find((item) => item.id === far.id)!.nearest_duplicate_distance_m, null);

    for (const key of ["DAnchor", "DNear", "DFar"]) await approve("doctor", h.ent[key]!);
    assert.match((await doctorOf("DAnchor")).code, /\S/, "approval assigns the permanent code");

    const chemist = await createChemist("CBase", 10, {
      owner_name: "R. Prakash",
      customer_status: "EXISTING",
      drug_license_number: "KA-B21-123456",
      phone: "9845022222",
      whatsapp_number: "9845022222",
      email: "store@example.com",
      address: "Opp. Bus Stand",
    }, false);
    assert.equal(chemist.owner_name, "R. Prakash");
    assert.equal(chemist.customer_status, "EXISTING");
    assert.ok(chemist.converted_to_existing_at, "the database stamps the conversion date of a chemist created EXISTING");
    assert.equal(chemist.drug_license_number, "KA-B21-123456");
    assert.equal(chemist.whatsapp_number, "9845022222");
    assert.equal(chemist.gps_accuracy_meters, 8);
    assert.equal(chemist.nearest_duplicate_distance_m, null, "no other chemist in the Micro-Area");
    await approve("chemist", chemist.id);
  });

  it("rejects any pin shifted away from the live GPS fix, or captured from a fix weaker than 20 m", async () => {
    for (const drift of [25, 50, 2]) {
      const shifted = fails(await call("MR1", "POST", "/api/doctors", doctorBody(`Drift${drift}`, 300, pinAt(300, drift))), 400, "VALIDATION_ERROR");
      assert.match(JSON.stringify(shifted), /latitude/, `a doctor pin ${drift} m off its anchor`);
      fails(await call("MR1", "POST", "/api/chemists", chemistBody(`Drift${drift}`, 300, pinAt(300, drift))), 400, "VALIDATION_ERROR");
    }
    fails(await call("MR1", "POST", "/api/doctors", doctorBody("Weak", 300, pinAt(300, 0, 25))), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "POST", "/api/chemists", chemistBody("Weak", 300, pinAt(300, 0, 20.5))), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "POST", "/api/doctors", doctorBody("Partial", 300, { gps_anchor_lat: P0.lat, gps_anchor_lng: undefined, gps_accuracy_meters: undefined })), 400, "VALIDATION_ERROR");

    // Floating-point noise (well under 0.5 m) between the pin and its fix is the same point.
    const exact = await createDoctor("DExact", 600, pinAt(600, 0.2, 20), false);
    near(exact.gps_anchor_lat, northOf(P0.lat, 599.8), 1e-9);
    ok(await call("ASM1", "POST", `/api/approvals/doctor/${exact.id}/reject`, { reason: "Test pin only" }));

    // A caller without an anchor sends the live fix as the pin; the server stores it as the anchor too.
    const legacy = ok(await call("MR1", "POST", "/api/chemists", {
      micro_area_id: h.ids.M2, name: "Tier Pharmacy Legacy", latitude: northOf(P0.lat, 650), longitude: P0.lon, pin_accuracy_meters: 9,
    }), 201).chemist as Json;
    assert.deepEqual([legacy.gps_anchor_lat, legacy.gps_anchor_lng, legacy.gps_accuracy_meters], [legacy.latitude, legacy.longitude, 9]);
    ok(await call("ASM1", "POST", `/api/approvals/chemist/${legacy.id}/reject`, { reason: "Test pin only" }));

    // The 0014 insert trigger stays a coarser backstop (100 m) for writers that bypass the API schema.
    await h.dbRejects(
      h.as("MR1", (c) =>
        c.query(
          `INSERT INTO public.doctors (micro_area_id, full_name, facility_type, latitude, longitude, pin_accuracy_meters, pin_captured_at,
                                       gps_anchor_lat, gps_anchor_lng, gps_accuracy_meters, status, created_by)
           VALUES ($1, 'Dr. Raw Drift', 'FRONT_DOOR', $2, $3, 8, now(), $4, $3, 8, 'PENDING_APPROVAL', $5)`,
          [h.ids.M2, northOf(P0.lat, 700), P0.lon, northOf(P0.lat, 850), h.uid("MR1")],
        ),
      ),
      "23514",
      "PIN_OUTSIDE_FINETUNE_RADIUS",
    );
    await h.dbRejects(
      h.owner(
        `INSERT INTO public.chemists (micro_area_id, name, latitude, longitude, pin_accuracy_meters, pin_captured_at,
                                      gps_anchor_lat, gps_anchor_lng, gps_accuracy_meters, status, created_by)
         VALUES ($1, 'Raw Weak Fix', $2, $3, 8, now(), $2, $3, 21, 'PENDING_APPROVAL', $4)`,
        [h.ids.M2, northOf(P0.lat, 700), P0.lon, h.uid("MR1")],
      ),
      "23514",
      /chemists_gps_accuracy_gate/,
    );
  });

  it("accepts only a canonical specialty on create and edit (select-only, never free text)", async () => {
    for (const specialty of ["Cardiology", "cardiologist", "Heart doctor", "Other"]) {
      const res = fails(await call("MR1", "POST", "/api/doctors", doctorBody(`Spec ${specialty}`, 900, { specialty })), 400, "VALIDATION_ERROR");
      assert.match(JSON.stringify(res), /specialty/);
    }
    const doctor = await createDoctor("DSpecialty", 900, { specialty: "ENT Specialist" }, false);
    assert.equal(doctor.specialty, "ENT Specialist");
    fails(await call("ASM1", "PATCH", `/api/doctors/${doctor.id}`, { specialty: "Ear Nose Throat" }), 400, "VALIDATION_ERROR");
    const fixed = ok(await call("ASM1", "PATCH", `/api/doctors/${doctor.id}`, { specialty: "Pulmonologist" })).doctor as Json;
    assert.equal(fixed.specialty, "Pulmonologist");
    ok(await call("ASM1", "POST", `/api/approvals/doctor/${doctor.id}/reject`, { reason: "Test doctor only" }));
  });

  it("makes an offline retry idempotent through client_uuid, including a concurrent replay", async () => {
    const uuid = randomUUID();
    const first = ok(await call("MR1", "POST", "/api/chemists", chemistBody("Outbox", 20, { client_uuid: uuid })), 201).chemist as Json;
    assert.equal(first.client_uuid, uuid);
    // The outbox replays the same payload (or a later edit of it): the original row comes back, nothing new is created.
    const replay = ok(await call("MR1", "POST", "/api/chemists", chemistBody("Outbox Edited", 20, { client_uuid: uuid })), 200).chemist as Json;
    assert.equal(replay.id, first.id);
    assert.equal(replay.name, "Tier Pharmacy Outbox");
    assert.equal((await h.owner("SELECT 1 FROM public.chemists WHERE client_uuid = $1", [uuid])).length, 1);

    const raced = randomUUID();
    const results = await Promise.all([1, 2].map(() => call("MR1", "POST", "/api/doctors", doctorBody("Raced", 30, { client_uuid: raced }))));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 201], JSON.stringify(results.map((r) => r.body)));
    assert.equal(results[0]!.body.doctor.id, results[1]!.body.doctor.id);
    assert.equal((await h.owner("SELECT 1 FROM public.doctors WHERE client_uuid = $1", [raced])).length, 1);

    // Another user can never claim (or read back) someone else's submission by reusing its uuid.
    fails(
      await call("MR2", "POST", "/api/chemists", { ...chemistBody("Thief", 0, { client_uuid: uuid }), micro_area_id: h.ids.BLR_A2_M1 }),
      409,
      "CLIENT_UUID_CONFLICT",
    );
    ok(await call("ASM1", "POST", `/api/approvals/doctor/${results[0]!.body.doctor.id}/reject`, { reason: "Duplicate of a test clinic" }));
    h.ent.COutbox = first.id;
    await approve("chemist", first.id);
  });

  it("gives a dispensing doctor zero linked chemists on every path", async () => {
    const refused = fails(
      await call("MR1", "POST", "/api/doctors", doctorBody("DispLinked", 25, { is_dispensing: true, linked_chemists: [{ chemist_id: h.ent.CBase, link_tier: "PRIMARY" }] })),
      400,
      "VALIDATION_ERROR",
    );
    assert.match(JSON.stringify(refused), /linked_chemists/);
    const dispensing = await createDoctor("DDisp", 25, { is_dispensing: true });
    assert.equal(dispensing.is_dispensing, true);

    fails(
      await call("MR1", "POST", "/api/chemists", chemistBody("ForDisp", 30, { linked_doctors: [{ doctor_id: h.ent.DDisp, link_tier: "SECONDARY" }] })),
      400,
      "DISPENSING_DOCTOR_HAS_NO_CHEMISTS",
    );
    // Creation never links a dispensing doctor, and the database refuses a raw link (an ACTIVE dispensing doctor
    // only gains chemists through an ASM-approved link request, which first clears the flag: see the 0016 test below).
    await h.dbRejects(
      h.owner(
        "INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, distance_meters, status) VALUES ($1, $2, 'SECONDARY', 0, 'PENDING_APPROVAL')",
        [h.ent.DDisp, h.ent.CBase],
      ),
      "23514",
      "DISPENSING_DOCTOR_HAS_NO_CHEMISTS",
    );
  });

  it("caps every link tier at 200 m, measured by the server from the two pins", async () => {
    await createChemist("CNear", 150);
    await createChemist("CFar", 230);
    for (const tier of TIERS) {
      const err = fails(
        await call("MR1", "POST", "/api/doctors", doctorBody(`Range${tier}`, 0, { linked_chemists: [{ chemist_id: h.ent.CFar, link_tier: tier }] })),
        400,
        "LINK_OUT_OF_RANGE",
      );
      assert.match(JSON.stringify(err), /230 m apart/);
      fails(
        await call("MR1", "POST", "/api/chemists", chemistBody(`Range${tier}`, 230, { linked_doctors: [{ doctor_id: h.ent.DAnchor, link_tier: tier }] })),
        400,
        "LINK_OUT_OF_RANGE",
      );
      fails(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.DAnchor, chemist_id: h.ent.CFar, link_tier: tier }), 400, "LINK_OUT_OF_RANGE");
    }

    // The database ignores any client-supplied distance and refuses > 200 m for every tier.
    for (const tier of TIERS) {
      await h.dbRejects(
        h.owner(
          "INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, distance_meters, status) VALUES ($1, $2, $3, 1, 'PENDING_APPROVAL')",
          [h.ent.DAnchor, h.ent.CFar, tier],
        ),
        "23514",
        /doctor_chemist_links_distance_range/,
      );
    }
    await h.owner(
      "INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, distance_meters, status) VALUES ($1, $2, 'TERRITORY', 1, 'PENDING_APPROVAL')",
      [h.ent.DFar, h.ent.CNear],
    );
    near((await linkRow("DFar", "CNear"))!.distance_meters, 0, 0.01);
    await h.owner("DELETE FROM public.doctor_chemist_links WHERE doctor_id = $1 AND chemist_id = $2", [h.ent.DFar, h.ent.CNear]);
  });

  it("keeps an MR's initial links pending and private until the ASM approves, then activates them PRIMARY first", async () => {
    fails(
      await call("MR1", "POST", "/api/doctors", doctorBody("TwoPrimaries", 5, {
        linked_chemists: [{ chemist_id: h.ent.CBase, link_tier: "PRIMARY" }, { chemist_id: h.ent.CNear, link_tier: "PRIMARY" }],
      })),
      400,
      "VALIDATION_ERROR",
    );
    const pendingChemist = await createChemist("CPending", 60, {}, false);
    fails(
      await call("MR1", "POST", "/api/doctors", doctorBody("ToPending", 5, { linked_chemists: [{ chemist_id: pendingChemist.id, link_tier: "SECONDARY" }] })),
      409,
      "LINK_TARGET_NOT_ACTIVE",
    );
    const otherArea = ok(await call("MR1", "POST", "/api/chemists", { ...chemistBody("OtherArea", 5), micro_area_id: h.ids.OTHER_AREA_M1 }), 201).chemist as Json;
    await approve("chemist", otherArea.id);
    fails(
      await call("MR1", "POST", "/api/doctors", doctorBody("CrossArea", 5, { linked_chemists: [{ chemist_id: otherArea.id, link_tier: "TERRITORY" }] })),
      400,
      "LINK_AREA_MISMATCH",
    );

    const doctor = await createDoctor("DLinked", 5, {
      linked_chemists: [{ chemist_id: h.ent.CNear, link_tier: "TERRITORY" }, { chemist_id: h.ent.CBase, link_tier: "PRIMARY" }],
    }, false);
    assert.deepEqual(doctor.linked_chemists.map((l: Json) => [l.chemist.id, l.link_tier, l.status]), [
      [h.ent.CBase, "PRIMARY", "PENDING_APPROVAL"],
      [h.ent.CNear, "TERRITORY", "PENDING_APPROVAL"],
    ]);
    near(doctor.linked_chemists[0].distance_meters, 5);
    near(doctor.linked_chemists[1].distance_meters, 145);

    const queued = (ok(await call("ASM1", "GET", "/api/approvals?entityType=doctor&limit=100")).items as Json[]).find((i) => i.id === doctor.id)!;
    assert.equal(queued.pending_link_count, 2);
    // Pending links are invisible outside the submitter's chain, and the pending doctor too.
    assert.equal((await h.as("MR2", (c) => c.query("SELECT id FROM public.doctor_chemist_links WHERE doctor_id = $1", [doctor.id]))).rows.length, 0);
    fails(await call("MR2", "GET", `/api/doctors/${doctor.id}`), 404, "DOCTOR_NOT_FOUND");
    assert.equal((await chemistOf("CBase")).linked_doctors.some((l: Json) => l.doctor.id === doctor.id && l.status === "PENDING_APPROVAL"), true);

    await approve("doctor", doctor.id);
    const active = await doctorOf("DLinked");
    assert.deepEqual(active.linked_chemists.map((l: Json) => [l.chemist.id, l.link_tier, l.status]), [
      [h.ent.CBase, "PRIMARY", "ACTIVE"],
      [h.ent.CNear, "TERRITORY", "ACTIVE"],
    ]);
    assert.equal((await linkRow("DLinked", "CBase"))!.approved_by, h.uid("ASM1"));
    const fromChemist = (await chemistOf("CNear")).linked_doctors.find((l: Json) => l.doctor.id === doctor.id);
    assert.equal(fromChemist.link_tier, "TERRITORY");
    // A chemist serves several doctors: CBase can still be linked to another doctor.
    ok(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.DNear, chemist_id: h.ent.CBase, link_tier: "SECONDARY" }), 201);
  });

  it("allows at most one ACTIVE PRIMARY per doctor: refused up front, demoted on a racing activation, unique in the database", async () => {
    fails(
      await call("MR1", "POST", "/api/chemists", chemistBody("SecondPrimary", 15, { linked_doctors: [{ doctor_id: h.ent.DLinked, link_tier: "PRIMARY" }] })),
      409,
      "PRIMARY_CHEMIST_ALREADY_SET",
    );
    fails(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.DLinked, chemist_id: h.ent.COutbox, link_tier: "PRIMARY" }), 409, "PRIMARY_CHEMIST_ALREADY_SET");

    // DFar has no Primary yet, so both pending chemists may ask; the second approval is demoted to SECONDARY.
    await createChemist("CRaceA", 160, { linked_doctors: [{ doctor_id: h.ent.DFar, link_tier: "PRIMARY" }] }, false);
    await createChemist("CRaceB", 170, { linked_doctors: [{ doctor_id: h.ent.DFar, link_tier: "PRIMARY" }] }, false);
    await approve("chemist", h.ent.CRaceA!);
    await approve("chemist", h.ent.CRaceB!);
    assert.deepEqual((await doctorOf("DFar")).linked_chemists.map((l: Json) => [l.chemist.id, l.link_tier, l.status]), [
      [h.ent.CRaceA, "PRIMARY", "ACTIVE"],
      [h.ent.CRaceB, "SECONDARY", "ACTIVE"],
    ]);

    await h.dbRejects(
      h.owner("UPDATE public.doctor_chemist_links SET link_tier = 'PRIMARY' WHERE doctor_id = $1 AND chemist_id = $2", [h.ent.DFar, h.ent.CRaceB]),
      "23505",
      /doctor_chemist_links_one_active_primary/,
    );
    // The legacy single-doctor column mirrors each chemist's best link.
    const [mirror] = await h.owner<{ linked_doctor_id: string }>("SELECT linked_doctor_id FROM public.chemists WHERE id = $1", [h.ent.CRaceB]);
    assert.equal(mirror!.linked_doctor_id, h.ent.DFar);
  });

  it("re-measures on approval (a re-dropped pin out of range rejects the link) and rejects the links of a rejected entity", async () => {
    await createChemist("CMove", 100, { linked_doctors: [{ doctor_id: h.ent.DAnchor, link_tier: "SECONDARY" }] }, false);
    near((await linkRow("DAnchor", "CMove"))!.distance_meters, 100);
    ok(await call("ASM1", "POST", `/api/approvals/chemist/${h.ent.CMove}/request-pin-redrop`, { reason: "Pin is on the wrong side of the road" }));
    ok(await call("MR1", "POST", `/api/chemists/${h.ent.CMove}/resubmit-pin`, { latitude: northOf(P0.lat, 260), longitude: P0.lon, pin_accuracy_meters: 9 }));
    // 0016: the pin move itself re-measures the pending link (it used to stay "linked" at its stale 100 m until approval).
    assert.equal((await linkRow("DAnchor", "CMove"))!.status, "REJECTED");
    assert.deepEqual((await chemistOf("CMove")).linked_doctors, [], "no profile lists a doctor 260 m away as linked");
    await approve("chemist", h.ent.CMove!);
    assert.equal((await linkRow("DAnchor", "CMove"))!.status, "REJECTED");
    assert.equal((await doctorOf("DAnchor")).linked_chemists.some((l: Json) => l.chemist.id === h.ent.CMove), false);

    await createChemist("CRej", 50, { linked_doctors: [{ doctor_id: h.ent.DAnchor, link_tier: "TERRITORY" }] }, false);
    fails(await call("ASM1", "POST", `/api/approvals/chemist/${h.ent.CRej}/reject`, {}), 400, "VALIDATION_ERROR");
    fails(await call("ASM1", "POST", `/api/approvals/chemist/${h.ent.CRej}/reject`, { reason: "  " }), 400, "VALIDATION_ERROR");
    ok(await call("ASM1", "POST", `/api/approvals/chemist/${h.ent.CRej}/reject`, { reason: "Shop is closed permanently" }));
    assert.equal((await linkRow("DAnchor", "CRej"))!.status, "REJECTED");
  });

  it("re-measures a doctor's pending links when its pin is re-dropped: in range refreshes the distance, out of range rejects at once", async () => {
    const doctor = await createDoctor("DDrop", 0, { linked_chemists: [{ chemist_id: h.ent.CNear, link_tier: "SECONDARY" }] }, false);
    near((await linkRow("DDrop", "CNear"))!.distance_meters, 150);

    ok(await call("ASM1", "POST", `/api/approvals/doctor/${doctor.id}/request-pin-redrop`, { reason: "Pin is on the main road" }));
    ok(await call("MR1", "POST", `/api/doctors/${doctor.id}/resubmit-pin`, { latitude: northOf(P0.lat, 60), longitude: P0.lon, pin_accuracy_meters: 6 }));
    const closer = (await linkRow("DDrop", "CNear"))!;
    assert.equal(closer.status, "PENDING_APPROVAL");
    near(closer.distance_meters, 90);

    ok(await call("ASM1", "POST", `/api/approvals/doctor/${doctor.id}/request-pin-redrop`, { reason: "Still not at the door" }));
    ok(await call("MR1", "POST", `/api/doctors/${doctor.id}/resubmit-pin`, { latitude: northOf(P0.lat, 2500), longitude: P0.lon, pin_accuracy_meters: 6 }));
    assert.equal((await linkRow("DDrop", "CNear"))!.status, "REJECTED");
    assert.deepEqual((await doctorOf("DDrop")).linked_chemists, []);
    await approve("doctor", doctor.id);
    assert.equal((await linkRow("DDrop", "CNear"))!.status, "REJECTED", "approval never revives an out-of-range link");
  });

  it("lets an ACTIVE dispensing doctor receive a link request; the ASM's approval clears Dispensing in the same transaction", async () => {
    assert.equal((await doctorOf("DDisp")).is_dispensing, true);
    await createChemist("CForDisp", 30);
    await createChemist("CForDisp2", 40);

    // Same rules as any doctor: <= 200 m (CFar is 205 m from DDisp), approved parties, one open request per pair.
    fails(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.DDisp, chemist_id: h.ent.CFar, link_tier: "SECONDARY" }), 400, "LINK_OUT_OF_RANGE");
    const filed = ok(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.DDisp, chemist_id: h.ent.CForDisp, link_tier: "PRIMARY" }), 201).link_request as Json;
    assert.equal(filed.status, "PENDING_APPROVAL");
    fails(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.DDisp, chemist_id: h.ent.CForDisp }), 409, "LINK_REQUEST_ALREADY_PENDING");
    assert.equal((await doctorOf("DDisp")).is_dispensing, true, "filing a request changes nothing");

    // An MR can never clear the flag by hand.
    await h.dbRejects(h.as("MR1", (c) => c.query("UPDATE public.doctors SET is_dispensing = false WHERE id = $1", [h.ent.DDisp])), "42501", /permission denied/);

    // Rejection keeps the doctor dispensing.
    const second = ok(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.DDisp, chemist_id: h.ent.CForDisp2, link_tier: "SECONDARY" }), 201).link_request as Json;
    ok(await call("ASM1", "POST", `/api/link-requests/${second.id}/reject`, { reason: "Not this pharmacy" }));
    assert.equal((await doctorOf("DDisp")).is_dispensing, true);
    assert.equal(await linkRow("DDisp", "CForDisp2"), undefined);

    // Approval: link ACTIVE and the doctor non-dispensing, audited.
    ok(await call("ASM1", "POST", `/api/link-requests/${filed.id}/approve`, {}));
    const doctor = await doctorOf("DDisp");
    assert.equal(doctor.is_dispensing, false);
    assert.deepEqual(doctor.linked_chemists.map((l: Json) => [l.chemist.id, l.link_tier, l.status]), [[h.ent.CForDisp, "PRIMARY", "ACTIVE"]]);
    const [log] = await h.owner<Json>(
      "SELECT new_values FROM public.entity_approval_logs WHERE chemist_id = $1 AND action = 'CHEMIST_RELINKED'",
      [h.ent.CForDisp],
    );
    assert.deepEqual(log!.new_values, { linked_doctor_id: h.ent.DDisp, link_tier: "PRIMARY", doctor_dispensing_cleared: true });

    // The doctor is now an ordinary Linked Pair: a further chemist follows the normal flow (one PRIMARY at most).
    fails(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.DDisp, chemist_id: h.ent.CForDisp2, link_tier: "PRIMARY" }), 409, "PRIMARY_CHEMIST_ALREADY_SET");
    ok(await call("MR1", "POST", "/api/link-requests", { doctor_id: h.ent.DDisp, chemist_id: h.ent.CForDisp2, link_tier: "SECONDARY" }), 201);
  });

  it("joins an ACTIVE Main Gate hospital in the same Micro-Area by reusing its shared pin", async () => {
    const gate = await createDoctor("GHosp", 400, { facility_type: "MAIN_GATE", clinic_name: "City Hospital", address: "Gate 2, Hosur Road" }, false);
    const joinBody = (key: string, over: Json = {}): Json => ({
      micro_area_id: h.ids.M2, full_name: `Dr. Campus ${key}`, facility_type: "MAIN_GATE", existing_facility_id: gate.id, ...over,
    });
    fails(await call("MR1", "POST", "/api/doctors", joinBody("Early")), 409, "FACILITY_NOT_ACTIVE");
    assert.deepEqual(ok(await call("MR1", "GET", `/api/doctors/main-gates?microAreaId=${h.ids.M2}`)).items, []);
    await approve("doctor", gate.id);

    const gates = ok(await call("MR1", "GET", `/api/doctors/main-gates?microAreaId=${h.ids.M2}`)).items as Json[];
    assert.deepEqual(gates.map((g) => [g.id, g.clinic_name, g.doctor_count]), [[gate.id, "City Hospital", 1]]);
    assert.equal(ok(await call("MR1", "GET", `/api/doctors/main-gates?microAreaId=${h.ids.M2}&search=city`)).items.length, 1);
    assert.equal(ok(await call("MR1", "GET", `/api/doctors/main-gates?microAreaId=${h.ids.M2}&search=zzz`)).items.length, 0);
    assert.equal(ok(await call("MR1", "GET", `/api/doctors/main-gates?microAreaId=${h.ids.M3}`)).items.length, 0);

    const joined = ok(await call("MR1", "POST", "/api/doctors", joinBody("One", { specialty: "Orthopedic Surgeon" })), 201).doctor as Json;
    assert.equal(joined.shared_facility_id, gate.id);
    assert.equal(joined.latitude, gate.latitude);
    assert.equal(joined.longitude, gate.longitude);
    assert.equal(joined.clinic_name, "City Hospital");
    assert.equal(joined.gps_anchor_lat, null, "a joined doctor never captures a pin of its own");
    assert.equal(joined.nearest_duplicate_distance_m, null, "campus colleagues are not duplicates");
    await approve("doctor", joined.id);
    // Naming any doctor of the campus resolves to the pin-owning gate.
    const second = ok(await call("MR1", "POST", "/api/doctors", joinBody("Two", { existing_facility_id: joined.id })), 201).doctor as Json;
    assert.equal(second.shared_facility_id, gate.id);
    await approve("doctor", second.id);
    assert.equal(ok(await call("MR1", "GET", `/api/doctors/main-gates?microAreaId=${h.ids.M2}`)).items[0].doctor_count, 3);

    fails(await call("MR1", "POST", "/api/doctors", joinBody("Door", { existing_facility_id: h.ent.DAnchor })), 409, "FACILITY_NOT_MAIN_GATE");
    fails(await call("MR1", "POST", "/api/doctors", joinBody("Wrong", { facility_type: "FRONT_DOOR" })), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "POST", "/api/doctors", joinBody("Pinned", pinAt(400))), 400, "VALIDATION_ERROR");
    fails(await call("MR1", "POST", "/api/doctors", joinBody("Elsewhere", { micro_area_id: h.ids.M3 })), 400, "FACILITY_MICRO_AREA_MISMATCH");
    fails(await call("MR2", "POST", "/api/doctors", joinBody("Stranger", { micro_area_id: h.ids.BLR_A2_M1 })), 404, "FACILITY_NOT_FOUND");

    // The database refuses to share a FRONT_DOOR pin even without the API.
    await h.dbRejects(
      h.as("MR1", (c) =>
        c.query(
          `INSERT INTO public.doctors (micro_area_id, full_name, facility_type, latitude, longitude, pin_accuracy_meters, pin_captured_at,
                                       shared_pin_doctor_id, status, created_by)
           VALUES ($1, 'Dr. Raw Door Share', 'MAIN_GATE', $2, $3, 8, now(), $4, 'PENDING_APPROVAL', $5)`,
          [h.ids.M2, P0.lat, P0.lon, h.ent.DAnchor, h.uid("MR1")],
        ),
      ),
      "23514",
      "MAIN_GATE_FACILITY_INVALID",
    );
  });

  it("notifies the RBM in-app and by a post-commit, 10 s-bounded Expo push when the ASM approves", async () => {
    await h.owner("UPDATE public.users SET push_token = $2 WHERE id = $1", [h.uid("RBM1"), PUSH_TOKEN]);
    sent.length = 0;
    const inAppBefore = (await h.owner("SELECT 1 FROM public.notifications WHERE user_id = $1 AND type = 'ENTITY_ASM_APPROVED'", [h.uid("RBM1")])).length;

    const doctor = await createDoctor("DPush", 700, {}, false);
    await approve("doctor", doctor.id);
    await h.push.settle();
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.message.to, PUSH_TOKEN);
    assert.equal(sent[0]!.message.title, "ASM approved new doctor");
    assert.equal(sent[0]!.message.data.entity_id, doctor.id);
    assert.ok(sent[0]!.signal instanceof AbortSignal);
    assert.equal(sent[0]!.signal.aborted, false);
    const [log] = await pushLogOf(doctor.id);
    assert.deepEqual([log!.recipient_user_id, log!.status, log!.notification_type, log!.expo_ticket_id], [h.uid("RBM1"), "SENT", "ENTITY_ASM_APPROVED", "ticket-1"]);
    const inAppAfter = (await h.owner("SELECT 1 FROM public.notifications WHERE user_id = $1 AND type = 'ENTITY_ASM_APPROVED'", [h.uid("RBM1")])).length;
    assert.equal(inAppAfter, inAppBefore + 1);

    // A provider timeout never fails or delays the committed approval.
    pushFailure = "TimeoutError";
    const chemist = await createChemist("CPush", 700, {}, false);
    await approve("chemist", chemist.id);
    pushFailure = null;
    await h.push.settle();
    assert.equal((await chemistOf("CPush")).status, "ACTIVE");
    const [failed] = await pushLogOf(chemist.id);
    assert.deepEqual([failed!.status, failed!.error_message], ["FAILED", "TimeoutError"]);

    await h.owner("UPDATE public.users SET push_token = NULL WHERE id = $1", [h.uid("RBM1")]);
    const silent = await createDoctor("DNoToken", 720, {}, false);
    await approve("doctor", silent.id);
    await h.push.settle();
    assert.deepEqual((await pushLogOf(silent.id)).map((r) => [r.status, r.error_message]), [["FAILED", "NO_PUSH_TOKEN"]]);

    // Only an ASM approval pushes: not a rejection, not an RBM deciding an ASM's own submission.
    const rejected = await createDoctor("DNoPush", 740, {}, false);
    ok(await call("ASM1", "POST", `/api/approvals/doctor/${rejected.id}/reject`, { reason: "Wrong clinic name" }));
    const asmOwn = await createDoctor("DAsmOwn", 760, {}, true, "ASM1");
    await h.push.settle();
    assert.equal((await pushLogOf(rejected.id)).length, 0);
    assert.equal((await pushLogOf(asmOwn.id)).length, 0);
    assert.equal(sent.length, 2);
  });

  it("forces RLS on doctor_chemist_links with least-privilege writes for the request role", async () => {
    const [rls] = await h.owner<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.doctor_chemist_links'::regclass",
    );
    assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true });

    const insert = (who: string, columns: string, values: string, params: unknown[]) =>
      h.as(who, (c) => c.query(`INSERT INTO public.doctor_chemist_links (${columns}) VALUES (${values})`, params));
    // An MR can never self-approve a link.
    await assert.rejects(
      insert("MR1", "doctor_id, chemist_id, link_tier, status, requested_by, approved_by, approved_at", "$1, $2, 'SECONDARY', 'ACTIVE', $3, $3, now()",
        [h.ent.DNear, h.ent.CNear, h.uid("MR1")]),
      (err: PgErr) => err.code === "42501" && /row-level security/.test(err.message),
    );
    // Nor write the server-measured distance, the mirror column, or touch another user's links.
    await assert.rejects(
      insert("MR1", "doctor_id, chemist_id, link_tier, distance_meters, status, requested_by", "$1, $2, 'SECONDARY', 1, 'PENDING_APPROVAL', $3",
        [h.ent.DNear, h.ent.CNear, h.uid("MR1")]),
      (err: PgErr) => err.code === "42501" && /permission denied/.test(err.message),
    );
    await assert.rejects(
      h.as("ASM1", (c) => c.query("UPDATE public.chemists SET linked_doctor_id = NULL WHERE id = $1", [h.ent.CBase])),
      (err: PgErr) => err.code === "42501",
    );
    const mrUpdate = await h.as("MR1", (c) => c.query("UPDATE public.doctor_chemist_links SET link_tier = 'TERRITORY' WHERE doctor_id = $1", [h.ent.DLinked]));
    assert.equal(mrUpdate.rowCount, 0);
    const mrDelete = await h.as("MR1", (c) => c.query("DELETE FROM public.doctor_chemist_links WHERE doctor_id = $1", [h.ent.DLinked]));
    assert.equal(mrDelete.rowCount, 0);
    assert.equal((await doctorOf("DLinked")).linked_chemists.length, 2);

    // Visibility follows both parties' territory RLS.
    const visible = async (who: string) =>
      (await h.as(who, (c) => c.query("SELECT id FROM public.doctor_chemist_links WHERE doctor_id = $1", [h.ent.DLinked]))).rows.length;
    assert.equal(await visible("MR1"), 2);
    assert.equal(await visible("ASM1"), 2);
    assert.equal(await visible("RBM1"), 2);
    assert.equal(await visible("MR2"), 0);
    assert.equal(await visible("MR3"), 0);
    assert.equal(await visible("ASM2"), 0);

    // The direct ASM may re-tier inside their own Micro-Areas; another ASM cannot.
    const otherAsm = await h.as("ASM2", (c) =>
      c.query("UPDATE public.doctor_chemist_links SET link_tier = 'SECONDARY' WHERE doctor_id = $1 AND chemist_id = $2", [h.ent.DLinked, h.ent.CNear]));
    assert.equal(otherAsm.rowCount, 0);
    const ownAsm = await h.as("ASM1", (c) =>
      c.query("UPDATE public.doctor_chemist_links SET link_tier = 'SECONDARY' WHERE doctor_id = $1 AND chemist_id = $2", [h.ent.DLinked, h.ent.CNear]));
    assert.equal(ownAsm.rowCount, 1);
    assert.equal((await linkRow("DLinked", "CNear"))!.link_tier, "SECONDARY");
  });
});
