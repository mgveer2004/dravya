import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { duplicateHitLine, findChemistDuplicates, findDoctorDuplicates, isSimilarName, MAX_DUPLICATE_HITS, normalizeEntityName } from "../src/features/directory/duplicate-detection";
import { chemist, doctor, MICRO_AREA_A, MICRO_AREA_B } from "./support/directory-fixtures";

/** Fixture entities sit at 12.97, 77.59; 0.0009° latitude is ~100 m. */
const at = (meters: number) => ({ latitude: 12.97 + meters / 111_195, longitude: 77.59 });

describe("duplicate name matching", () => {
  it("normalizes honorifics, punctuation and spacing", () => {
    assert.equal(normalizeEntityName("Dr.  Anita   Rao"), "anita rao");
    assert.equal(normalizeEntityName("DOCTOR anita-rao"), "anita rao");
    assert.equal(normalizeEntityName("  "), "");
  });

  it("matches equal names, reordered words and long containment only", () => {
    assert.ok(isSimilarName("Dr. Anita Rao", "anita rao"));
    assert.ok(isSimilarName("Rao Anita", "Dr Anita Rao"));
    assert.ok(isSimilarName("Sri Sai Medicals", "Sri Sai Medicals & General Stores"));
    assert.ok(!isSimilarName("Rao", "Rao Heart Clinic"), "short fragments never match by containment");
    assert.ok(!isSimilarName("Anita Rao", "Kavya Shetty"));
    assert.ok(!isSimilarName("", "Anita"));
  });
});

describe("nearby doctor warning (<= 100 m, same Micro-Area, non-blocking)", () => {
  const near = doctor({ name: "Dr. Kavya Shetty", facilityName: "Shetty Clinic", ...at(60) });
  const far = doctor({ name: "Dr. Far Away", facilityName: "Far Clinic", ...at(140) });
  const otherMicro = doctor({ name: "Dr. Kavya Shetty", microAreaId: MICRO_AREA_B, ...at(10) });
  const rejected = doctor({ name: "Dr. Gone", status: "REJECTED", ...at(5) });
  const pool = [near, far, otherMicro, rejected];

  it("lists visible doctors within 100 m of the pin, with distance", () => {
    const hits = findDoctorDuplicates(pool, { microAreaId: MICRO_AREA_A, point: at(0), fullName: "Dr. New Person", clinicName: "New Clinic" });
    assert.deepEqual(hits.map((h) => [h.name, h.distanceMeters, h.reason]), [["Dr. Kavya Shetty", 60, "NEARBY"]]);
    assert.equal(duplicateHitLine(hits[0]!), "Shetty Clinic · 60m away");
  });

  it("catches a similar name anywhere in the Micro-Area, even before the pin is locked", () => {
    const hits = findDoctorDuplicates(pool, { microAreaId: MICRO_AREA_A, point: null, fullName: "Far Away", clinicName: "" });
    assert.deepEqual(hits.map((h) => [h.name, h.reason, h.distanceMeters]), [["Dr. Far Away", "SIMILAR_NAME", null]]);
    assert.equal(duplicateHitLine(hits[0]!), "Far Clinic · Similar name in this Micro-Area");
  });

  it("matches a similar clinic name too", () => {
    const hits = findDoctorDuplicates(pool, { microAreaId: MICRO_AREA_A, point: at(500), fullName: "Dr. Someone", clinicName: "far clinic" });
    assert.deepEqual(hits.map((h) => h.name), ["Dr. Far Away"]);
  });

  it("does not flag doctors of a joined Main Gate campus for sharing its pin or hospital name", () => {
    const gate = doctor({ name: "Dr. Gate Owner", facilityType: "MAIN_GATE", facilityName: "Lotus Hospital" });
    const colleague = doctor({ name: "Dr. Colleague", facilityType: "MAIN_GATE", facilityName: "Lotus Hospital", sharedFacilityId: gate.id });
    const input = { microAreaId: MICRO_AREA_A, point: at(0), fullName: "Dr. New Joiner", clinicName: "Lotus Hospital", joinedFacilityId: gate.id };
    assert.deepEqual(findDoctorDuplicates([gate, colleague], input), []);
    const sameName = findDoctorDuplicates([gate, colleague], { ...input, fullName: "Colleague" });
    assert.deepEqual(sameName.map((h) => [h.name, h.reason]), [["Dr. Colleague", "SIMILAR_NAME"]], "a same-named doctor on campus is still flagged");
  });

  it("caps the list and needs a Micro-Area", () => {
    const crowd = Array.from({ length: 9 }, (_, i) => doctor({ name: `Dr. Crowd ${i}`, facilityName: `Clinic ${i}`, ...at(i * 5) }));
    assert.equal(findDoctorDuplicates(crowd, { microAreaId: MICRO_AREA_A, point: at(0), fullName: "x", clinicName: "y" }).length, MAX_DUPLICATE_HITS);
    assert.deepEqual(findDoctorDuplicates(crowd, { microAreaId: null, point: at(0), fullName: "x", clinicName: "y" }), []);
  });
});

describe("nearby chemist warning", () => {
  it("flags shops within 100 m or with a similar name in the Micro-Area", () => {
    const near = chemist({ name: "Apollo Pharmacy", ownerName: "Suresh", ...at(40) });
    const named = chemist({ name: "Sri Sai Medicals", ...at(400) });
    const far = chemist({ name: "MedPlus", ...at(300) });
    const hits = findChemistDuplicates([near, named, far], { microAreaId: MICRO_AREA_A, point: at(0), shopName: "sri sai medicals" });
    assert.deepEqual(hits.map((h) => [h.name, h.reason]), [
      ["Apollo Pharmacy", "NEARBY"],
      ["Sri Sai Medicals", "SIMILAR_NAME"],
    ]);
    assert.equal(duplicateHitLine(hits[0]!), "Suresh · 40m away");
  });
});
