import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDirectoryEntries, filterEntries, parseSearch, resolveTier, TIER_FILTER_OPTIONS, type DirectoryEntry } from "../src/features/directory/entries";
import { selectMapEntities } from "../src/features/directory/map-filter";
import { buildMapPinsFor } from "../src/features/directory/map-pins";
import { chemist, doctor } from "./support/directory-fixtures";

const rao = doctor({ name: "Dr. Anita Rao", specialty: "Cardiologist", category: "A" });
const iyer = doctor({ name: "Dr. Iyer", specialty: "Pediatrician", category: "B" });
const das = doctor({ name: "Dr. Das", specialty: "Cardiologist", category: "C" });
const unset = doctor({ name: "Dr. Unset", category: null });
const raoChem = chemist({ name: "Sri Sai Medicals", linkedDoctorId: rao.id, linkedDoctorName: rao.name });
const solo = chemist({ name: "Green Cross" });
const entries = buildDirectoryEntries([rao, iyer, das, unset], [raoChem, solo]);

const base = { type: "ALL", chip: "ALL", query: "" } as const;
const name = (entry: DirectoryEntry) => (entry.type === "independent_chemist" ? entry.chemist.name : entry.doctor.name);
const names = (filters: Parameters<typeof filterEntries>[1]) => filterEntries(entries, filters).map(name).sort();
const pinNames = (filters: Parameters<typeof selectMapEntities>[1]) => buildMapPinsFor(selectMapEntities(entries, filters)).map((pin) => pin.title).sort();

describe("Clinic Tier search phrases", () => {
  it("parses Class / Clinic / Tier + A / B / C, case-insensitive, and keeps the other words", () => {
    assert.deepEqual(parseSearch("Class A"), { words: [], tiers: ["A"] });
    assert.deepEqual(parseSearch("clinic b"), { words: [], tiers: ["B"] });
    assert.deepEqual(parseSearch("TIER C"), { words: [], tiers: ["C"] });
    assert.deepEqual(parseSearch("class-a rao"), { words: ["rao"], tiers: ["A"] });
    assert.deepEqual(parseSearch("classic"), { words: ["classic"], tiers: [] }, "no tier letter, plain search");
    assert.deepEqual(parseSearch("clinic abc"), { words: ["clinic", "abc"], tiers: [] }, "the letter must stand alone");
  });

  for (const [query, expected] of [
    ["Class A", ["Dr. Anita Rao"]],
    ["Clinic A", ["Dr. Anita Rao"]],
    ["Tier A", ["Dr. Anita Rao"]],
    ["class b", ["Dr. Iyer"]],
    ["Clinic B", ["Dr. Iyer"]],
    ["Class C", ["Dr. Das"]],
    ["clinic c", ["Dr. Das"]],
  ] as const) {
    it(`"${query}" keeps only doctors of that tier (no independent chemists, no untiered doctors)`, () => {
      assert.deepEqual(names({ ...base, query }), [...expected]);
    });
  }

  it("combines a tier phrase with other words", () => {
    assert.deepEqual(names({ ...base, query: "Class C cardio" }), ["Dr. Das"]);
    assert.deepEqual(names({ ...base, query: "Class A iyer" }), []);
  });
});

describe("Tier ▾ filter", () => {
  it("offers All Tiers + Class A · Core, Class B · Medium, Class C · Standard", () => {
    assert.deepEqual(
      TIER_FILTER_OPTIONS.map((option) => option.label),
      ["All Tiers", "Class A · Core", "Class B · Medium", "Class C · Standard"],
    );
  });

  it("filters the list to doctors of the chosen tier and keeps their linked chemists in the card", () => {
    const hits = filterEntries(entries, { ...base, tier: "A" });
    assert.deepEqual(hits.map(name), ["Dr. Anita Rao"]);
    assert.equal(hits[0]!.type, "linked_pair");
    assert.equal(names({ ...base, tier: "ALL" }).length, 5);
  });

  it("stacks with the specialty chip and with a tier named in the search", () => {
    assert.deepEqual(names({ ...base, chip: "Cardiologist", tier: "C" }), ["Dr. Das"]);
    assert.deepEqual(names({ ...base, query: "Class A", tier: "B" }), [], "two different tiers can never both match");
  });

  it("does not apply to Independent Chemists", () => {
    assert.equal(resolveTier("INDEPENDENT_CHEMISTS", "A"), "ALL");
    assert.equal(resolveTier("ALL", "B"), "B");
  });

  it("counts per tier for the menu", () => {
    const counts = TIER_FILTER_OPTIONS.map((option) => filterEntries(entries, { ...base, tier: option.value }).length);
    assert.deepEqual(counts, [5, 1, 1, 1]);
  });
});

describe("Territory Map mirrors the tier filter", () => {
  it("Tier ▾ keeps only that tier's doctor pins (no chemist pins)", () => {
    assert.deepEqual(pinNames({ ...base, tier: "A" }), ["Dr. Anita Rao"]);
    assert.deepEqual(pinNames({ ...base, tier: "B" }), ["Dr. Iyer"]);
  });

  it("a `Class C` search does the same on the map", () => {
    assert.deepEqual(pinNames({ ...base, query: "Class C" }), ["Dr. Das"]);
  });

  it("All Tiers restores every pin", () => {
    assert.equal(pinNames({ ...base, tier: "ALL" }).length, 6);
  });
});
