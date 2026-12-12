import "./support/quiet.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createFieldHarness, PIN, type Harness, type Json, type PgErr } from "./support/field-harness.ts";

/**
 * MR profile edits (drizzle/0015): the MR edits contact channels any time, fills Clinic Tier / Gender / Medical Reg. No. /
 * Drug License No. once while empty, and can touch nothing else. Enforced by the strict MR schemas, the API fill-once
 * check, the widened update policy and guard_entity_update. The ASM keeps full editing. Real Express HTTP + PGlite.
 */
describe("MR 3-tier profile edits on doctors and chemists (HTTP + PGlite)", () => {
  let h: Harness;
  const call: Harness["call"] = (...args) => h.call(...args);
  const ok = (res: Parameters<Harness["ok"]>[0], status?: number) => h.ok(res, status);
  const fails = (res: Parameters<Harness["fails"]>[0], status: number, code: string) => h.fails(res, status, code);

  const create = async (kind: "doctor" | "chemist", key: string, over: Json = {}, approve = true, who = "MR1", micro = "BLR_A1_M1") => {
    const base = { micro_area_id: h.ids[micro], latitude: PIN.lat, longitude: PIN.lon, pin_accuracy_meters: 8 };
    const body: Json =
      kind === "doctor"
        ? { ...base, full_name: `Dr. Edit ${key}`, clinic_name: `${key} Clinic`, facility_type: "FRONT_DOOR", ...over }
        : { ...base, name: `Edit Pharmacy ${key}`, ...over };
    const entity = ok(await call(who, "POST", kind === "doctor" ? "/api/doctors" : "/api/chemists", body), 201)[kind] as Json;
    if (approve) ok(await call("ASM1", "POST", `/api/approvals/${kind}/${entity.id}/approve`, {}));
    h.ent[key] = entity.id as string;
    return entity;
  };
  const patchDoctor = (who: string, key: string, body: Json) => call(who, "PATCH", `/api/doctors/${h.ent[key]}`, body);
  const patchChemist = (who: string, key: string, body: Json) => call(who, "PATCH", `/api/chemists/${h.ent[key]}`, body);

  before(async () => {
    h = await createFieldHarness();
  });

  after(async () => {
    await h?.close();
  });

  it("persists an optional Clinic Tier on create (null when skipped, strict A / B / C)", async () => {
    assert.equal((await create("doctor", "TierC", { category: "C" }, false)).category, "C");
    assert.equal((await create("doctor", "TierNone", {}, false)).category, null);
    for (const category of ["D", "CLASS_A", "a", ""]) {
      fails(await call("MR1", "POST", "/api/doctors", { micro_area_id: h.ids.BLR_A1_M1, full_name: `Dr. Bad Tier ${category}`, facility_type: "FRONT_DOOR", latitude: PIN.lat, longitude: PIN.lon, pin_accuracy_meters: 8, category }), 400, "VALIDATION_ERROR");
    }
  });

  it("lets the MR update and clear contact channels and the OPD window any number of times", async () => {
    await create("doctor", "Contact");
    const first = ok(await patchDoctor("MR1", "Contact", { phone: "9845011111", whatsapp_number: "+919845011111", email: "dr.one@example.com", opd_window: "MORNING" })).doctor;
    assert.deepEqual([first.phone, first.whatsapp_number, first.email, first.opd_window], ["9845011111", "+919845011111", "dr.one@example.com", "MORNING"]);
    const second = ok(await patchDoctor("MR1", "Contact", { phone: "9845022222", opd_window: "BOTH" })).doctor;
    assert.deepEqual([second.phone, second.whatsapp_number, second.opd_window], ["9845022222", "+919845011111", "BOTH"]);
    const cleared = ok(await patchDoctor("MR1", "Contact", { email: null, whatsapp_number: null })).doctor;
    assert.deepEqual([cleared.email, cleared.whatsapp_number, cleared.phone], [null, null, "9845022222"]);
    fails(await patchDoctor("MR1", "Contact", { email: "not-an-email" }), 400, "VALIDATION_ERROR");
    fails(await patchDoctor("MR1", "Contact", { opd_window: "NIGHT" }), 400, "VALIDATION_ERROR");
    fails(await patchDoctor("MR1", "Contact", {}), 400, "VALIDATION_ERROR");

    await create("chemist", "CContact");
    ok(await patchChemist("MR1", "CContact", { phone: "9845033333", email: "shop@example.com" }));
    const chem = ok(await patchChemist("MR1", "CContact", { phone: "9845044444", whatsapp_number: "9845044444", email: null })).chemist;
    assert.deepEqual([chem.phone, chem.whatsapp_number, chem.email], ["9845044444", "9845044444", null]);

    // Every MR edit is audited with the MR as the actor.
    const logs = await h.owner<{ actor_user_id: string; action: string }>(
      "SELECT actor_user_id, action::text AS action FROM public.entity_approval_logs WHERE doctor_id = $1 AND action = 'EDITED'",
      [h.ent.Contact],
    );
    assert.equal(logs.length, 3);
    assert.ok(logs.every((l) => l.actor_user_id === h.uid("MR1")));
  });

  it("lets the MR set each fill-once field while empty, then refuses any change with 409 FIELD_ALREADY_SET", async () => {
    await create("doctor", "Fill");
    const set = ok(await patchDoctor("MR1", "Fill", { category: "B", gender: "FEMALE", medical_reg_number: "KMC-77812" })).doctor;
    assert.deepEqual([set.category, set.gender, set.medical_reg_number], ["B", "FEMALE", "KMC-77812"]);
    for (const body of [{ category: "A" }, { category: "B" }, { gender: "MALE" }, { medical_reg_number: "KMC-00001" }]) {
      const err = fails(await patchDoctor("MR1", "Fill", body), 409, "FIELD_ALREADY_SET");
      assert.equal(err.details[0].path, Object.keys(body)[0]);
    }
    // A fill-once field can never be cleared by the MR, and a mixed body is refused as a whole.
    fails(await patchDoctor("MR1", "Fill", { category: null }), 400, "VALIDATION_ERROR");
    fails(await patchDoctor("MR1", "Fill", { phone: "9845055555", gender: "OTHER" }), 409, "FIELD_ALREADY_SET");
    assert.equal((await h.owner<{ phone: string | null }>("SELECT phone FROM public.doctors WHERE id = $1", [h.ent.Fill]))[0]!.phone, null);

    // Filled at creation counts as filled.
    await create("doctor", "FillAtCreate", { category: "A" });
    fails(await patchDoctor("MR1", "FillAtCreate", { category: "C" }), 409, "FIELD_ALREADY_SET");
    ok(await patchDoctor("MR1", "FillAtCreate", { gender: "MALE" }));

    await create("chemist", "CFill");
    assert.equal(ok(await patchChemist("MR1", "CFill", { drug_license_number: "KA-B21-554433" })).chemist.drug_license_number, "KA-B21-554433");
    fails(await patchChemist("MR1", "CFill", { drug_license_number: "KA-B21-000000" }), 409, "FIELD_ALREADY_SET");

    // The database enforces the same rule for any path that skips the API.
    await h.dbRejects(
      h.as("MR1", (c) => c.query("UPDATE public.doctors SET category = 'A' WHERE id = $1", [h.ent.Fill])),
      "DV409",
      "FIELD_ALREADY_SET: category",
    );
    await h.dbRejects(
      h.as("MR1", (c) => c.query("UPDATE public.chemists SET drug_license_number = NULL WHERE id = $1", [h.ent.CFill])),
      "DV409",
      "FIELD_ALREADY_SET: drug_license_number",
    );
  });

  it("rejects every locked field from the MR, outside-Area entities, rejected rows and other MRs' pending rows", async () => {
    await create("doctor", "Locked");
    for (const locked of [
      { full_name: "Dr. Renamed" }, { qualification: "MD" }, { specialty: "Cardiologist" }, { clinic_name: "New Clinic" },
      { facility_type: "MAIN_GATE" }, { address: "Elsewhere" }, { latitude: 13 }, { longitude: 77 }, { gps_anchor_lat: 13 },
      { is_dispensing: true }, { code: "DHC26HCPA9999" }, { status: "INACTIVE" }, { micro_area_id: h.ids.BLR_A2_M1 },
      { timings: "9-1" }, { date_of_birth: "1970-01-01" },
    ]) {
      fails(await patchDoctor("MR1", "Locked", locked), 400, "VALIDATION_ERROR");
    }
    await create("chemist", "CLocked");
    for (const locked of [{ name: "Renamed" }, { owner_name: "Someone" }, { customer_status: "EXISTING" }, { address: "Elsewhere" }, { latitude: 13 }, { linked_doctor_id: null }]) {
      fails(await patchChemist("MR1", "CLocked", locked), 400, "VALIDATION_ERROR");
    }

    // Another MR's Area: the row does not exist for MR1, and MR2 cannot reach MR1's entities either.
    fails(await call("MR1", "PATCH", `/api/doctors/${h.ent.Do2}`, { phone: "9845066666" }), 404, "DOCTOR_NOT_FOUND");
    fails(await patchDoctor("MR2", "Locked", { phone: "9845066666" }), 404, "DOCTOR_NOT_FOUND");
    fails(await patchChemist("MR3", "CLocked", { phone: "9845066666" }), 404, "CHEMIST_NOT_FOUND");

    // A REJECTED submission stays read-only for the MR, in the API and in the database.
    await create("doctor", "Rejected", {}, false);
    ok(await call("ASM1", "POST", `/api/approvals/doctor/${h.ent.Rejected}/reject`, { reason: "Duplicate test doctor" }));
    const rejected = await patchDoctor("MR1", "Rejected", { phone: "9845077777" });
    assert.ok([403, 404].includes(rejected.status), JSON.stringify(rejected.body));
    const raw = await h.as("MR1", (c) => c.query("UPDATE public.doctors SET phone = '9845077777' WHERE id = $1", [h.ent.Rejected]));
    assert.equal(raw.rowCount, 0, "the update policy matches no REJECTED row for an MR");

    // The MR's own pending submission is editable; another MR never sees it.
    await create("doctor", "OwnPending", {}, false);
    assert.equal(ok(await patchDoctor("MR1", "OwnPending", { phone: "9845088888", category: "A" })).doctor.category, "A");
    fails(await patchDoctor("MR2", "OwnPending", { phone: "9845088888" }), 404, "DOCTOR_NOT_FOUND");

    // RBM / CEO still have no profile edit route.
    fails(await patchDoctor("RBM1", "Locked", { phone: "9845099999" }), 403, "FORBIDDEN");
    fails(await patchDoctor("CEO", "Locked", { phone: "9845099999" }), 403, "FORBIDDEN");

    // Database: locked columns raise even when the column is granted (the ASM needs it).
    await assert.rejects(
      h.as("MR1", (c) => c.query("UPDATE public.doctors SET clinic_name = 'Raw Rename' WHERE id = $1", [h.ent.Locked])),
      (err: PgErr) => err.code === "42501" && /Locked column\(s\) for the MR/.test(err.message),
    );
    await assert.rejects(
      h.as("MR1", (c) => c.query("UPDATE public.chemists SET owner_name = 'Raw Owner' WHERE id = $1", [h.ent.CLocked])),
      (err: PgErr) => err.code === "42501",
    );
  });

  it("keeps full ASM editing, including fill-once fields the MR already set", async () => {
    const asmEdit = ok(await patchDoctor("ASM1", "Fill", {
      category: "A", gender: "OTHER", medical_reg_number: "KMC-99999", opd_window: "EVENING", whatsapp_number: "9845010101",
      clinic_name: "Fill Heart Clinic", specialty: "Cardiologist",
    })).doctor;
    assert.deepEqual(
      [asmEdit.category, asmEdit.gender, asmEdit.medical_reg_number, asmEdit.opd_window, asmEdit.whatsapp_number, asmEdit.clinic_name],
      ["A", "OTHER", "KMC-99999", "EVENING", "9845010101", "Fill Heart Clinic"],
    );
    fails(await patchDoctor("ASM1", "Fill", { full_name: "Dr. Locked Name" }), 400, "VALIDATION_ERROR");
    const chem = ok(await patchChemist("ASM1", "CFill", { drug_license_number: "KA-B21-112233", owner_name: "R. Owner", whatsapp_number: "9845020202" })).chemist;
    assert.deepEqual([chem.drug_license_number, chem.owner_name, chem.whatsapp_number], ["KA-B21-112233", "R. Owner", "9845020202"]);
  });
});
