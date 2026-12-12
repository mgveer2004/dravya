import { ConsentRecordPayloadSchema, CreateChemistRequestSchema, CreateDoctorRequestSchema, SPECIALTIES } from "@dravya/shared";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, NetworkError } from "../src/api/errors";
import {
  buildConsentRecords,
  buildEntityPreview,
  CONSENT_LABEL,
  doctorPoint,
  EMPTY_CHEMIST_DRAFT,
  EMPTY_CONSENT,
  EMPTY_DOCTOR_DRAFT,
  filterHospitals,
  hospitalsFromDirectory,
  isDoctorPinReady,
  isLinkSectionVisible,
  joinHospital,
  PIN_MODE_COPY,
  setDispensing,
  setFacilityType,
  setGateMode,
  SPECIALTY_OPTIONS,
  validateChemistDraft,
  validateDoctorDraft,
  type ChemistDraft,
  type DoctorDraft,
  type JoinedHospital,
} from "../src/features/directory/add-entity";
import { evaluatePinFix, type VerifiedPin } from "../src/features/directory/gps-pin";
import { describeCreateError } from "../src/features/directory/submit-errors";
import { submitNotice } from "../src/features/directory/submit-entity";
import { buildTerritoryTree } from "../src/features/directory/territory-picker";
import { AREA_1, MICRO_AREA_A, MICRO_AREA_B, doctor } from "./support/directory-fixtures";

const CLIENT_UUID = "5c1e0a3e-8a1f-4b9e-9d2c-0f6a1b2c3d4e";
const CHEMIST_1 = "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1";
const CHEMIST_2 = "c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2";
const DOCTOR_1 = "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1";
const GATE_ID = "9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a";

const pin: VerifiedPin = { latitude: 12.97, longitude: 77.59, accuracyMeters: 9.5, capturedAt: "2026-12-10T05:30:00.000Z" };
const consent = { dataProcessing: true };

const validDoctor: DoctorDraft = {
  ...EMPTY_DOCTOR_DRAFT,
  microAreaId: MICRO_AREA_A,
  fullName: "  Dr.  Anita   Rao ",
  gender: "FEMALE",
  qualification: "MD",
  specialty: "Cardiologist",
  facilityName: "Rao Heart Clinic",
  medicalRegNumber: " KMC 123456 ",
  isDispensing: false,
  opdWindow: "EVENING",
  phone: "98450 12345",
  email: "Anita.Rao@Example.com",
  facilityType: "FRONT_DOOR",
  pin,
  address: "  1st floor, above Axis Bank,  MG Road ",
  linkedChemists: [
    { partnerId: CHEMIST_1, tier: "PRIMARY" },
    { partnerId: CHEMIST_2, tier: "TERRITORY" },
  ],
  consent,
};

const validChemist: ChemistDraft = {
  ...EMPTY_CHEMIST_DRAFT,
  microAreaId: MICRO_AREA_A,
  name: "Sri Sai Medicals",
  ownerName: "Ramesh Kumar",
  customerStatus: "NEW",
  drugLicenseNumber: "ka-b21-123456",
  phone: "080 2345 6789",
  whatsappNumber: "+91 98450 12345",
  pin,
  address: "Opposite City Hospital",
  linkedDoctors: [{ partnerId: DOCTOR_1, tier: "SECONDARY" }],
  consent,
};

const hospital: JoinedHospital = { id: GATE_ID, name: "Lotus Hospital", latitude: 12.95, longitude: 77.55, address: "Old Airport Road", doctorCount: 3 };

describe("Add Doctor (5 sections) -> strict POST /api/doctors body", () => {
  it("builds the full request: profile fields, contact, the live GPS pin (pin == anchor), tiered links, client_uuid", () => {
    const result = validateDoctorDraft(validDoctor, CLIENT_UUID);
    assert.ok(result.ok);
    assert.deepEqual(result.request, {
      client_uuid: CLIENT_UUID,
      micro_area_id: MICRO_AREA_A,
      full_name: "Dr. Anita Rao",
      gender: "FEMALE",
      qualification: "MD",
      specialty: "Cardiologist",
      clinic_name: "Rao Heart Clinic",
      medical_reg_number: "KMC 123456",
      is_dispensing: false,
      opd_window: "EVENING",
      phone: "98450 12345",
      email: "anita.rao@example.com",
      facility_type: "FRONT_DOOR",
      address: "1st floor, above Axis Bank, MG Road",
      latitude: 12.97,
      longitude: 77.59,
      pin_accuracy_meters: 9.5,
      pin_captured_at: "2026-12-10T05:30:00.000Z",
      gps_anchor_lat: 12.97,
      gps_anchor_lng: 77.59,
      gps_accuracy_meters: 9.5,
      linked_chemists: [
        { chemist_id: CHEMIST_1, link_tier: "PRIMARY" },
        { chemist_id: CHEMIST_2, link_tier: "TERRITORY" },
      ],
    });
    assert.doesNotThrow(() => CreateDoctorRequestSchema.parse(result.request), "re-parses against the shared contract");
    for (const protectedKey of ["status", "approval_status", "approved_by", "total_visit_count", "nearest_duplicate_distance_m"]) {
      assert.equal(protectedKey in result.request, false, `${protectedKey} is never sent`);
    }
  });

  it("reports every missing required field at once", () => {
    const result = validateDoctorDraft(EMPTY_DOCTOR_DRAFT);
    assert.ok(!result.ok);
    assert.deepEqual(Object.keys(result.errors).sort(), ["address", "consent", "facilityName", "facilityType", "fullName", "isDispensing", "microAreaId", "specialty"]);
  });

  it("requires a live pin once a pin mode is chosen", () => {
    const noPin = validateDoctorDraft({ ...validDoctor, pin: null });
    assert.ok(!noPin.ok && noPin.errors.pin?.includes("live GPS"));
  });

  it("submits exactly the locked live GPS fix: pin == anchor, zero manual drag offset", () => {
    const check = evaluatePinFix({ latitude: 12.9712345, longitude: 77.5945678, accuracy: 14.26, timestamp: Date.parse("2026-12-10T05:30:00.000Z"), mocked: false });
    assert.ok(check.ok);
    const result = validateDoctorDraft({ ...validDoctor, pin: check.pin }, CLIENT_UUID);
    assert.ok(result.ok);
    const body = result.request as Record<string, unknown>;
    assert.equal(body.latitude, 12.9712345);
    assert.equal(body.longitude, 77.5945678);
    assert.equal(body.gps_anchor_lat, body.latitude);
    assert.equal(body.gps_anchor_lng, body.longitude);
    assert.equal(body.gps_accuracy_meters, 14.3);
    assert.equal(body.pin_accuracy_meters, 14.3);
  });

  it("a tampered body whose pin was shifted off the live anchor is refused by the shared contract", () => {
    const body = validateDoctorDraftOk();
    for (const meters of [2, 25, 50]) {
      const shifted = { ...body, latitude: body.latitude! + meters / 111_195 };
      assert.equal(CreateDoctorRequestSchema.safeParse(shifted).success, false, `${meters}m drag is rejected`);
    }
  });

  it("blocks submission without DPDP data-processing consent", () => {
    const result = validateDoctorDraft({ ...validDoctor, consent: { dataProcessing: false } });
    assert.ok(!result.ok && result.errors.consent !== undefined);
  });

  it("sends the optional Clinic Tier only when chosen", () => {
    assert.equal(validateDoctorDraftOk().category, undefined);
    const tiered = validateDoctorDraft({ ...validDoctor, clinicTier: "B" }, CLIENT_UUID);
    assert.ok(tiered.ok && tiered.request.category === "B");
  });

  it("refuses two Primary chemists for one doctor", () => {
    const result = validateDoctorDraft({
      ...validDoctor,
      linkedChemists: [
        { partnerId: CHEMIST_1, tier: "PRIMARY" },
        { partnerId: CHEMIST_2, tier: "PRIMARY" },
      ],
    });
    assert.ok(!result.ok && result.errors.linkedChemists?.includes("one Primary"));
  });
});

describe("Rule 2A: Dispensing Doctor = Yes", () => {
  it("hides Section 5 and clears every chemist link", () => {
    const dispensing = setDispensing(validDoctor, true);
    assert.equal(isLinkSectionVisible(dispensing), false);
    assert.deepEqual(dispensing.linkedChemists, []);
    assert.equal(isLinkSectionVisible(setDispensing(dispensing, false)), true);
    assert.equal(isLinkSectionVisible(EMPTY_DOCTOR_DRAFT), true, "undecided still shows the section");
  });

  it("never sends linked_chemists for a dispensing doctor, even from a stale draft", () => {
    const result = validateDoctorDraft({ ...validDoctor, isDispensing: true }, CLIENT_UUID);
    assert.ok(result.ok);
    assert.equal(result.request.is_dispensing, true);
    assert.equal(result.request.linked_chemists, undefined);
  });

  it("is enforced by the shared schema too", () => {
    const parsed = CreateDoctorRequestSchema.safeParse({ ...validateDoctorDraftOk(), is_dispensing: true });
    assert.equal(parsed.success, false);
  });
});

function validateDoctorDraftOk() {
  const result = validateDoctorDraft(validDoctor, CLIENT_UUID);
  assert.ok(result.ok);
  return result.request;
}

describe("Rule 3A: Main Gate -> Join Existing Hospital", () => {
  const draft = { ...validDoctor, facilityType: "MAIN_GATE" as const, pin: null, facilityName: "", linkedChemists: [] };

  it("joining reuses the hospital's shared pin and name, so Submit unlocks without a fresh capture", () => {
    const joined = joinHospital(setGateMode(draft, "JOIN"), hospital);
    assert.equal(joined.facilityName, "Lotus Hospital");
    assert.deepEqual(doctorPoint(joined), { latitude: 12.95, longitude: 77.55 });
    assert.equal(isDoctorPinReady(joined), true);
    const result = validateDoctorDraft(joined, CLIENT_UUID);
    assert.ok(result.ok);
    assert.equal(result.request.existing_facility_id, GATE_ID);
    assert.equal(result.request.facility_type, "MAIN_GATE");
    for (const key of ["latitude", "longitude", "pin_accuracy_meters", "gps_anchor_lat", "clinic_name"]) assert.equal(key in result.request, false, `${key} omitted`);
  });

  it("JOIN without a hospital, or a new gate without a pin, keeps Submit locked", () => {
    const joinNoHospital = setGateMode(draft, "JOIN");
    assert.equal(isDoctorPinReady(joinNoHospital), false);
    const result = validateDoctorDraft(joinNoHospital);
    assert.ok(!result.ok && result.errors.joinedHospital !== undefined);
    assert.equal(isDoctorPinReady(draft), false);
    assert.equal(isDoctorPinReady({ ...draft, pin }), true);
  });

  it("switching back to a new gate or to Front Door forgets the borrowed hospital", () => {
    const joined = joinHospital(draft, hospital);
    const fresh = setGateMode(joined, "NEW");
    assert.equal(fresh.joinedHospital, null);
    assert.equal(fresh.facilityName, "");
    const front = setFacilityType(joined, "FRONT_DOOR");
    assert.equal(front.joinedHospital, null);
    assert.equal(front.gateMode, "NEW");
  });

  it("offline fallback lists ACTIVE pin-owning gates of the Micro-Area with their doctor counts", () => {
    const gate = doctor({ name: "Dr. Gate", facilityType: "MAIN_GATE", facilityName: "Lotus Hospital" });
    const joinedA = doctor({ facilityType: "MAIN_GATE", sharedFacilityId: gate.id });
    const joinedB = doctor({ facilityType: "MAIN_GATE", sharedFacilityId: gate.id });
    const pendingGate = doctor({ facilityType: "MAIN_GATE", facilityName: "New Hospital", status: "PENDING_APPROVAL" });
    const otherMicro = doctor({ facilityType: "MAIN_GATE", facilityName: "Far Hospital", microAreaId: MICRO_AREA_B });
    const front = doctor({ facilityName: "Clinic" });
    const list = hospitalsFromDirectory([gate, joinedA, joinedB, pendingGate, otherMicro, front], MICRO_AREA_A);
    assert.deepEqual(list.map((h) => [h.id, h.name, h.doctorCount]), [[gate.id, "Lotus Hospital", 3]]);
    assert.deepEqual(hospitalsFromDirectory([gate], null), []);
  });

  it("type-to-search narrows the hospital list", () => {
    const list = [hospital, { ...hospital, id: DOCTOR_1, name: "Apollo Clinic", address: null }];
    assert.deepEqual(filterHospitals(list, "lotus").map((h) => h.name), ["Lotus Hospital"]);
    assert.deepEqual(filterHospitals(list, "airport").map((h) => h.name), ["Lotus Hospital"]);
    assert.deepEqual(filterHospitals(list, "").map((h) => h.name), ["Apollo Clinic", "Lotus Hospital"]);
  });
});

describe("Add Chemist (5 sections) -> strict POST /api/chemists body", () => {
  it("builds the full request with owner, status, license, contact, anchor and tiered doctor links", () => {
    const result = validateChemistDraft(validChemist, CLIENT_UUID);
    assert.ok(result.ok);
    assert.deepEqual(result.request, {
      client_uuid: CLIENT_UUID,
      micro_area_id: MICRO_AREA_A,
      name: "Sri Sai Medicals",
      owner_name: "Ramesh Kumar",
      customer_status: "NEW",
      drug_license_number: "KA-B21-123456",
      phone: "080 2345 6789",
      whatsapp_number: "+91 98450 12345",
      address: "Opposite City Hospital",
      latitude: 12.97,
      longitude: 77.59,
      pin_accuracy_meters: 9.5,
      pin_captured_at: "2026-12-10T05:30:00.000Z",
      gps_anchor_lat: 12.97,
      gps_anchor_lng: 77.59,
      gps_accuracy_meters: 9.5,
      linked_doctors: [{ doctor_id: DOCTOR_1, link_tier: "SECONDARY" }],
    });
    assert.doesNotThrow(() => CreateChemistRequestSchema.parse(result.request));
  });

  it("requires micro-area, shop name, owner, status, pin, landmark and consent", () => {
    const result = validateChemistDraft(EMPTY_CHEMIST_DRAFT);
    assert.ok(!result.ok);
    assert.deepEqual(Object.keys(result.errors).sort(), ["address", "consent", "customerStatus", "microAreaId", "name", "ownerName", "pin"]);
  });

  it("rejects an invalid email, and a tampered body whose pin drifted off the live anchor", () => {
    const badEmail = validateChemistDraft({ ...validChemist, email: "not-an-email" });
    assert.ok(!badEmail.ok && badEmail.errors.email !== undefined);
    const result = validateChemistDraft(validChemist, CLIENT_UUID);
    assert.ok(result.ok);
    const shifted = { ...result.request, longitude: result.request.longitude + 25 / 108_400 };
    assert.equal(CreateChemistRequestSchema.safeParse(shifted).success, false);
  });
});

describe("offline preview + submit notices", () => {
  const tree = buildTerritoryTree(
    [{ id: "5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a", name: "Karnataka" }] as never,
    [{ id: "6b6b6b6b-6b6b-4b6b-8b6b-6b6b6b6b6b6b", name: "Bengaluru", state_id: "5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a" }] as never,
    [{ id: AREA_1, code: "BLR-01", name: "Indiranagar", cityId: "6b6b6b6b-6b6b-4b6b-8b6b-6b6b6b6b6b6b", microAreas: [{ id: MICRO_AREA_A, name: "HAL 2nd Stage" }] }],
  );

  it("captures territory labels and the facility point for the local Directory row", () => {
    const selection = { stateId: null, cityId: null, areaId: AREA_1, microAreaId: MICRO_AREA_A };
    assert.deepEqual(buildEntityPreview(tree, selection, { latitude: 12.95, longitude: 77.55 }), {
      micro_area_name: "HAL 2nd Stage",
      area_id: AREA_1,
      area_code: "BLR-01",
      area_name: "Indiranagar",
      latitude: 12.95,
      longitude: 77.55,
    });
  });

  it("explains sent, sent-without-consent and saved-offline outcomes", () => {
    assert.deepEqual(submitNotice(" Dr.  Rao ", { status: "CREATED", id: DOCTOR_1, consentQueued: true }), {
      message: "Dr. Rao was submitted for ASM approval.",
      tone: "info",
    });
    assert.equal(submitNotice("Dr. Rao", { status: "CREATED", id: DOCTOR_1, consentQueued: false }).tone, "warning");
    const queued = submitNotice("Sri Sai", { status: "QUEUED", clientUuid: CLIENT_UUID });
    assert.equal(queued.tone, "info");
    assert.match(queued.message, /saved securely on this phone/);
  });
});

describe("DPDP consent records", () => {
  const id = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";

  it("emits a single DATA_PROCESSING record that passes the sync contract", () => {
    const doctorRecords = buildConsentRecords({ kind: "doctor", id }, { dataProcessing: true });
    assert.deepEqual(
      doctorRecords.map((r) => [r.consent_type, r.granted]),
      [["DATA_PROCESSING", true]],
    );
    for (const record of doctorRecords) {
      assert.equal(record.target_type, "DOCTOR");
      assert.equal(record.doctor_id, id);
      assert.doesNotThrow(() => ConsentRecordPayloadSchema.parse(record));
    }
    for (const record of buildConsentRecords({ kind: "chemist", id }, { dataProcessing: true })) {
      assert.equal(record.target_type, "CHEMIST");
      assert.equal(record.chemist_id, id);
      assert.doesNotThrow(() => ConsentRecordPayloadSchema.parse(record));
    }
  });

  it("still replays the WhatsApp decision of an outbox row queued by an older build", () => {
    const legacy = buildConsentRecords({ kind: "chemist", id }, { dataProcessing: true, whatsappMedicalUpdates: false });
    assert.deepEqual(
      legacy.map((r) => [r.consent_type, r.granted]),
      [
        ["DATA_PROCESSING", true],
        ["WHATSAPP_MEDICAL_UPDATES", false],
      ],
    );
    for (const record of legacy) assert.doesNotThrow(() => ConsentRecordPayloadSchema.parse(record));
  });

  it("asks one concise required checkbox per entity", () => {
    assert.match(CONSENT_LABEL.doctor, /^Confirmed that the doctor consents .* clinic location strictly for identity verification and Dravya field operations\.$/);
    assert.match(CONSENT_LABEL.chemist, /^Confirmed that the chemist consents .* shop location strictly for identity verification and Dravya field operations\.$/);
    assert.deepEqual(Object.keys(EMPTY_CONSENT), ["dataProcessing"]);
  });
});

describe("Pin Mode copy", () => {
  it("describes the place in plain words and never shows geofence numbers", () => {
    assert.equal(PIN_MODE_COPY.FRONT_DOOR.copy, "Single clinic, chamber, or polyclinic with a direct entrance.");
    assert.equal(PIN_MODE_COPY.MAIN_GATE.copy, "Large multi-building hospital or medical campus with an outer main gate.");
    for (const { copy } of Object.values(PIN_MODE_COPY)) {
      assert.doesNotMatch(copy, /\d/, "no distances or timers");
      assert.doesNotMatch(copy, /android|iphone|watermark|joint visit/i);
    }
  });
});

describe("select-only specialty and submit errors", () => {
  it("offers exactly the canonical shared specialties, nothing typed", () => {
    assert.deepEqual(
      SPECIALTY_OPTIONS.map((option) => option.id),
      [...SPECIALTIES],
    );
    assert.ok(SPECIALTY_OPTIONS.every((option) => option.label === option.id));
  });

  it("refuses a free-text specialty in the draft and in the shared request schema", () => {
    const typed = validateDoctorDraft({ ...validDoctor, specialty: "Heart doctor" as never });
    assert.ok(!typed.ok && typed.errors.specialty !== undefined);
    assert.equal(CreateDoctorRequestSchema.safeParse({ ...validateDoctorDraftOk(), specialty: "Heart doctor" }).success, false);
    assert.equal(CreateDoctorRequestSchema.safeParse({ ...validateDoctorDraftOk(), specialty: "cardiologist" }).success, false, "case must match the canonical value");
  });

  it("explains failures in plain language", () => {
    assert.match(describeCreateError(new NetworkError(false)), /No connection/);
    assert.match(describeCreateError(new ApiError(500, "INTERNAL")), /try again/);
    assert.match(describeCreateError(new Error("boom")), /try again/);
  });
});
