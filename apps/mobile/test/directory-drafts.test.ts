import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EMPTY_CHEMIST_DRAFT, EMPTY_CONSENT, EMPTY_DOCTOR_DRAFT, joinHospital, type ChemistDraft, type DoctorDraft } from "../src/features/directory/add-entity";
import {
  createDraftStore,
  DRAFT_SAVE_DEBOUNCE_MS,
  fromChemistRecord,
  fromDoctorRecord,
  isChemistDraftBlank,
  isDoctorDraftBlank,
  sanitizeSelection,
  toChemistRecord,
  toDoctorRecord,
} from "../src/features/directory/draft-storage";
import { EMPTY_SELECTION, type TerritorySelection } from "../src/features/directory/territory-picker";
import { APP_META } from "../src/storage/app-meta";
import { runMigrations } from "../src/storage/database";
import { wrapNodeSqlite } from "./support/fakes";

const SELECTION: TerritorySelection = { stateId: "s1", cityId: "c1", areaId: "a1", microAreaId: "m1" };
const NOW = new Date("2026-12-11T05:00:00.000Z");
const GATE_ID = "9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a";

const filled: DoctorDraft = {
  ...EMPTY_DOCTOR_DRAFT,
  microAreaId: "m1",
  fullName: "Dr. Anita Rao",
  gender: "FEMALE",
  qualification: "DM",
  specialty: "Cardiologist",
  facilityName: "Rao Heart Clinic",
  medicalRegNumber: "KMC 1234",
  isDispensing: false,
  opdWindow: "BOTH",
  clinicTier: "B",
  phone: "98450 12345",
  whatsappNumber: "98450 12345",
  email: "anita@example.com",
  facilityType: "FRONT_DOOR",
  address: "Above Axis Bank, MG Road",
  linkedChemists: [{ partnerId: "c1", tier: "PRIMARY" }],
  // These must never be persisted:
  pin: { latitude: 12.97, longitude: 77.59, accuracyMeters: 8, capturedAt: "2026-12-11T04:59:00.000Z" },
  consent: { dataProcessing: true },
};

const filledChemist: ChemistDraft = {
  ...EMPTY_CHEMIST_DRAFT,
  microAreaId: "m1",
  name: "Sri Sai Medicals",
  ownerName: "Ramesh",
  customerStatus: "EXISTING",
  drugLicenseNumber: "KA-B21-1",
  phone: "080 2345 6789",
  address: "4th Cross",
  linkedDoctors: [{ partnerId: "d1", tier: "TERRITORY" }],
  pin: { latitude: 12.97, longitude: 77.59, accuracyMeters: 8 },
  consent: { dataProcessing: true },
};

async function freshStore() {
  const db = wrapNodeSqlite(":memory:");
  await runMigrations(db);
  return { db, store: createDraftStore(async () => db) };
}

describe("draft records (5-section Add Doctor / Add Chemist)", () => {
  it("auto-saves after 600 ms of typing silence", () => {
    assert.equal(DRAFT_SAVE_DEBOUNCE_MS, 600);
  });

  it("round-trips every typed field, choice, tier link and the territory", () => {
    const restored = fromDoctorRecord(toDoctorRecord(filled, SELECTION, NOW));
    const { pin: _pin, consent: _consent, ...typed } = restored.draft;
    const { pin: _p, consent: _c, ...expected } = filled;
    assert.deepEqual(typed, expected);
    assert.deepEqual(restored.selection, SELECTION);
    assert.equal(restored.joinedHospitalId, null);

    const chemist = fromChemistRecord(toChemistRecord(filledChemist, SELECTION, NOW));
    const { pin: _cp, consent: _cc, ...chemistTyped } = chemist.draft;
    const { pin: _ep, consent: _ec, ...chemistExpected } = filledChemist;
    assert.deepEqual(chemistTyped, chemistExpected);
  });

  it("never keeps any coordinates (live GPS pin, joined hospital pin) or the DPDP consent ticks", () => {
    const joined = joinHospital({ ...filled, facilityType: "MAIN_GATE" }, { id: GATE_ID, name: "Lotus Hospital", latitude: 12.95, longitude: 77.55, address: null, doctorCount: 2 });
    for (const record of [toDoctorRecord(filled, SELECTION, NOW), toDoctorRecord(joined, SELECTION, NOW), toChemistRecord(filledChemist, SELECTION, NOW)]) {
      const json = JSON.stringify(record);
      for (const forbidden of ["latitude", "longitude", "anchor", "accuracy", "12.97", "12.95", "consent", "dataProcessing"]) {
        assert.equal(json.includes(forbidden), false, `${forbidden} is not persisted`);
      }
    }
    const restored = fromDoctorRecord(toDoctorRecord(filled, SELECTION, NOW));
    assert.equal(restored.draft.pin, null);
    assert.deepEqual(restored.draft.consent, EMPTY_CONSENT);
    assert.equal(fromChemistRecord(toChemistRecord(filledChemist, SELECTION, NOW)).draft.pin, null);
  });

  it("keeps only the id of a joined hospital, to be re-resolved against the live list", () => {
    const joined = joinHospital({ ...filled, facilityType: "MAIN_GATE" }, { id: GATE_ID, name: "Lotus Hospital", latitude: 12.95, longitude: 77.55, address: null, doctorCount: 2 });
    const restored = fromDoctorRecord(toDoctorRecord(joined, SELECTION, NOW));
    assert.equal(restored.joinedHospitalId, GATE_ID);
    assert.equal(restored.draft.joinedHospital, null);
    assert.equal(restored.draft.gateMode, "JOIN");
    assert.equal(restored.draft.facilityName, "", "the hospital's name comes back with the hospital");
  });

  it("never restores chemist links for a dispensing doctor", () => {
    const record = toDoctorRecord({ ...filled, isDispensing: true }, SELECTION, NOW);
    assert.deepEqual(record.linked_chemists, []);
    assert.deepEqual(fromDoctorRecord({ ...record, linked_chemists: [{ partner_id: "c1", tier: "PRIMARY" }] }).draft.linkedChemists, []);
  });

  it("treats a form with no typed text or choices as blank", () => {
    assert.equal(isDoctorDraftBlank({ ...EMPTY_DOCTOR_DRAFT, fullName: "   " }), true);
    assert.equal(isDoctorDraftBlank(filled), false);
    assert.equal(isDoctorDraftBlank({ ...EMPTY_DOCTOR_DRAFT, opdWindow: "MORNING" }), false);
    assert.equal(isDoctorDraftBlank({ ...EMPTY_DOCTOR_DRAFT, clinicTier: "A" }), false);
    assert.equal(isDoctorDraftBlank({ ...EMPTY_DOCTOR_DRAFT, isDispensing: true }), false);
    assert.equal(isChemistDraftBlank(EMPTY_CHEMIST_DRAFT), true);
    assert.equal(isChemistDraftBlank({ ...EMPTY_CHEMIST_DRAFT, linkedDoctors: [{ partnerId: "d1", tier: "PRIMARY" }] }), false);
    assert.equal(isChemistDraftBlank({ ...EMPTY_CHEMIST_DRAFT, customerStatus: "NEW" }), false);
  });

  it("drops a stale Area or Micro-Area from a restored selection", () => {
    const areas = new Set(["a1"]);
    assert.deepEqual(sanitizeSelection(SELECTION, areas, new Set(["m1"])), SELECTION);
    assert.deepEqual(sanitizeSelection(SELECTION, areas, new Set()), { ...SELECTION, microAreaId: null });
    assert.deepEqual(sanitizeSelection(SELECTION, new Set(["other"]), new Set(["m1"])), EMPTY_SELECTION);
  });

  it("reads a draft written before the 5-section form (legacy keys ignored, new fields defaulted)", () => {
    const legacyDoctor = APP_META.addDoctorDraft.schema.parse({
      state_id: "s1",
      city_id: "c1",
      area_id: "a1",
      micro_area_id: "m1",
      saved_at: NOW.toISOString(),
      full_name: "Dr. Old",
      specialty: "GP",
      // A free-text specialty from before select-only is dropped, never offered back as a typed value.
      facility_name: "Old Clinic",
      facility_type: "FRONT_DOOR",
      category: "A",
    });
    const restored = fromDoctorRecord(legacyDoctor);
    assert.equal(restored.draft.fullName, "Dr. Old");
    assert.equal(restored.draft.specialty, null);
    assert.equal(restored.draft.isDispensing, null);
    assert.deepEqual(restored.draft.linkedChemists, []);

    const legacyChemist = APP_META.addChemistDraft.schema.parse({
      state_id: "s1",
      city_id: "c1",
      area_id: "a1",
      micro_area_id: "m1",
      saved_at: NOW.toISOString(),
      name: "Old Rx",
      linked_doctor_id: "d1",
    });
    assert.equal(fromChemistRecord(legacyChemist).draft.name, "Old Rx");
  });
});

describe("draft store (encrypted app_meta)", () => {
  it("saves, reloads and clears a doctor draft", async () => {
    const { store } = await freshStore();
    assert.equal(await store.loadDoctor(), null);
    await store.saveDoctor(filled, SELECTION, NOW);
    const loaded = await store.loadDoctor();
    assert.equal(loaded?.draft.fullName, "Dr. Anita Rao");
    assert.deepEqual(loaded?.draft.linkedChemists, [{ partnerId: "c1", tier: "PRIMARY" }]);
    await store.clear("doctor");
    assert.equal(await store.loadDoctor(), null);
  });

  it("keeps doctor and chemist drafts independent", async () => {
    const { store } = await freshStore();
    await store.saveDoctor(filled, SELECTION, NOW);
    await store.saveChemist(filledChemist, SELECTION, NOW);
    await store.clear("doctor");
    assert.equal(await store.loadDoctor(), null);
    assert.equal((await store.loadChemist())?.draft.ownerName, "Ramesh");
  });

  it("saving a blank form removes the stored draft instead of saving an empty shell", async () => {
    const { store } = await freshStore();
    await store.saveDoctor(filled, SELECTION, NOW);
    await store.saveDoctor(EMPTY_DOCTOR_DRAFT, SELECTION, NOW);
    assert.equal(await store.loadDoctor(), null);
  });

  it("ignores a stored draft that no longer matches the schema", async () => {
    const { db, store } = await freshStore();
    await db.runAsync("INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)", [APP_META.addDoctorDraft.key, JSON.stringify({ full_name: 5 }), NOW.toISOString()]);
    assert.equal(await store.loadDoctor(), null);
  });

  it("never throws when the database is unavailable", async () => {
    const broken = createDraftStore(async () => {
      throw new Error("db closed");
    });
    assert.equal(await broken.loadDoctor(), null);
    await broken.saveDoctor(filled, SELECTION, NOW);
    await broken.clear("chemist");
  });
});
