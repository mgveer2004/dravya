import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, NetworkError } from "../src/api/errors";
import {
  applyProfileUpdate,
  buildProfilePatch,
  canEditProfile,
  currentValue,
  describeProfileEditError,
  FIELD_SPEC,
  fieldAction,
  fieldTier,
} from "../src/features/directory/profile-edit";
import { CLINIC_TIER_OPTIONS } from "../src/features/directory/profile-options";
import { contactRows } from "../src/features/directory/profile-view";
import { chemist, doctor } from "./support/directory-fixtures";

describe("profile edit tiers", () => {
  it("contact channels and the OPD window are always editable; the rest is fill-once", () => {
    for (const field of ["phone", "whatsapp_number", "email", "opd_window"] as const) assert.equal(fieldTier(field), "editable");
    for (const field of ["category", "gender", "medical_reg_number", "drug_license_number"] as const) assert.equal(fieldTier(field), "fill_once");
  });

  it("offers `+ Add` while empty, `Edit` on a filled editable field, nothing on a filled fill-once field", () => {
    assert.deepEqual(fieldAction("phone", null, true), { field: "phone", mode: "add" });
    assert.deepEqual(fieldAction("phone", "  ", true), { field: "phone", mode: "add" });
    assert.deepEqual(fieldAction("phone", "9845012345", true), { field: "phone", mode: "edit" });
    assert.deepEqual(fieldAction("gender", null, true), { field: "gender", mode: "add" });
    assert.equal(fieldAction("gender", "MALE", true), null);
    assert.equal(fieldAction("phone", null, false), null, "editing off: no action at all");
  });

  it("locks editing on local outbox previews and on rejected / inactive rows", () => {
    assert.equal(canEditProfile(doctor()), true);
    assert.equal(canEditProfile(doctor({ status: "PENDING_APPROVAL" })), true);
    assert.equal(canEditProfile(doctor({ localSync: { state: "PENDING_SYNC", reason: null } })), false);
    assert.equal(canEditProfile(chemist({ status: "REJECTED" })), false);
    assert.equal(canEditProfile(chemist({ status: "INACTIVE" })), false);
  });

  it("contact rows always list Phone, WhatsApp and Email with `Not added` gaps", () => {
    const rows = contactRows(doctor({ phone: "98450 12345" }), true);
    assert.deepEqual(
      rows.map((row) => [row.label, row.value, row.action?.mode ?? null]),
      [
        ["Phone", "98450 12345", "edit"],
        ["WhatsApp", null, "add"],
        ["Email", null, "add"],
      ],
    );
    assert.equal(contactRows(doctor(), false).every((row) => row.action === null), true);
  });

  it("clinic tier chips read `Class A · Core`, `Class B · Medium`, `Class C · Standard`", () => {
    assert.deepEqual(
      CLINIC_TIER_OPTIONS.map((option) => option.label),
      ["Class A · Core", "Class B · Medium", "Class C · Standard"],
    );
    assert.equal(FIELD_SPEC.category.control, "chips");
    assert.equal(FIELD_SPEC.email.keyboard, "email-address");
  });

  it("prefills the modal from the stored value", () => {
    assert.equal(currentValue(doctor({ opdWindow: "BOTH" }), "opd_window"), "BOTH");
    assert.equal(currentValue(chemist({ drugLicenseNumber: "KA-1" }), "drug_license_number"), "KA-1");
    assert.equal(currentValue(chemist(), "gender"), null);
  });
});

describe("profile patch body", () => {
  it("sends exactly one allowlisted field", () => {
    assert.deepEqual(buildProfilePatch("doctor", "phone", " 9845012345 "), { ok: true, kind: "doctor", body: { phone: "9845012345" } });
    assert.deepEqual(buildProfilePatch("doctor", "category", "A"), { ok: true, kind: "doctor", body: { category: "A" } });
    assert.deepEqual(buildProfilePatch("chemist", "drug_license_number", "KA-B21-1"), { ok: true, kind: "chemist", body: { drug_license_number: "KA-B21-1" } });
  });

  it("clears an editable field with null, but never a fill-once field", () => {
    assert.deepEqual(buildProfilePatch("doctor", "email", "  "), { ok: true, kind: "doctor", body: { email: null } });
    const refused = buildProfilePatch("doctor", "medical_reg_number", "");
    assert.equal(refused.ok, false);
  });

  it("rejects malformed values before any request", () => {
    assert.equal(buildProfilePatch("doctor", "email", "not-an-email").ok, false);
    assert.equal(buildProfilePatch("doctor", "category", "Z").ok, false);
    assert.equal(buildProfilePatch("chemist", "opd_window", "MORNING").ok, false, "chemists have no OPD window");
  });
});

describe("profile edit errors and cache", () => {
  it("explains a 409 FIELD_ALREADY_SET and offline in plain language", () => {
    assert.match(describeProfileEditError(new ApiError(409, "FIELD_ALREADY_SET", "x")), /ASM/);
    assert.match(describeProfileEditError(new NetworkError(false)), /internet/);
    assert.match(describeProfileEditError(new ApiError(403, "SOMETHING", "x")), /permission/);
  });

  it("swaps the saved row into the cached snapshot", () => {
    const before = doctor({ phone: null });
    const other = doctor();
    const snapshot = { doctors: [before, other], chemists: [chemist()], fromCache: false };
    const next = applyProfileUpdate(snapshot, { ...before, phone: "9845012345" });
    assert.equal(next.doctors[0]!.phone, "9845012345");
    assert.equal(next.doctors[1], other);
    assert.equal(next.chemists, snapshot.chemists);
  });
});
