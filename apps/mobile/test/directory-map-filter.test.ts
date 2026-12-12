import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDirectoryEntries, filterEntries } from "../src/features/directory/entries";
import { selectMapEntities } from "../src/features/directory/map-filter";
import { buildMapPinsFor } from "../src/features/directory/map-pins";
import { chemist, doctor, MICRO_AREA_B } from "./support/directory-fixtures";

const rao = doctor({ name: "Dr. Anita Rao", specialty: "Cardiologist" });
const iyer = doctor({ name: "Dr. Iyer", specialty: "Pediatrician", facilityName: "Lotus Kids Clinic", microAreaId: MICRO_AREA_B, microAreaName: "Dev 5th Block" });
const raoChem = chemist({ name: "Sri Sai Medicals", linkedDoctorId: rao.id, linkedDoctorName: rao.name, customerStatus: "EXISTING" });
const solo = chemist({ name: "Green Cross", customerStatus: "NEW", microAreaId: MICRO_AREA_B, microAreaName: "Dev 5th Block" });
const entries = buildDirectoryEntries([rao, iyer], [raoChem, solo]);

const base = { type: "ALL", chip: "ALL", query: "" } as const;
const pinNames = (filters: Parameters<typeof selectMapEntities>[1]) => buildMapPinsFor(selectMapEntities(entries, filters)).map((pin) => pin.title).sort();

describe("Directory search", () => {
  it("finds every doctor and chemist in a Micro-Area by its name", () => {
    const hits = filterEntries(entries, { ...base, query: "dev 5th block" });
    const names = hits.map((e) => (e.type === "independent_chemist" ? e.chemist.name : e.doctor.name)).sort();
    assert.deepEqual(names, ["Dr. Iyer", "Green Cross"]);
  });

  it("matches facility and specialty text too", () => {
    assert.equal(filterEntries(entries, { ...base, query: "cardio" }).length, 1);
    assert.equal(filterEntries(entries, { ...base, query: "rao heart" }).length, 1);
  });
});

describe("Territory Map mirrors the Directory filters", () => {
  it("shows every pin of the Area when nothing is filtered", () => {
    assert.equal(pinNames(base).length, 4);
  });

  it("searching one doctor shows only that doctor, never their unrelated linked chemist", () => {
    assert.deepEqual(pinNames({ ...base, query: "anita rao" }), ["Dr. Anita Rao"]);
  });

  it("searching a chemist shows only that chemist pin", () => {
    assert.deepEqual(pinNames({ ...base, query: "sai medicals" }), ["Sri Sai Medicals"]);
  });

  it("a Micro-Area search keeps the doctors and chemists inside that Micro-Area only", () => {
    assert.deepEqual(pinNames({ ...base, query: "dev 5th block" }), ["Dr. Iyer", "Green Cross"]);
  });

  it("a specialty chip keeps only matching doctors (no chemist pins)", () => {
    assert.deepEqual(pinNames({ ...base, chip: "Cardiologist" }), ["Dr. Anita Rao"]);
  });

  it("a New / Existing chip keeps only chemists of that kind", () => {
    assert.deepEqual(pinNames({ type: "INDEPENDENT_CHEMISTS", chip: "NEW", query: "" }), ["Green Cross"]);
  });

  it("clearing the filters restores all pins", () => {
    assert.equal(pinNames({ ...base, query: "zzz" }).length, 0);
    assert.equal(pinNames(base).length, 4);
  });
});
