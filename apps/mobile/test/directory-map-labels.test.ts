import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mapPinLabel, NAME_LABEL_ALWAYS_MAX_PINS, NAME_LABEL_MAX_LATITUDE_DELTA, showNameLabels } from "../src/features/directory/map-labels";
import { DEFAULT_MAP_LAYER, mapStyleFor, nextMapLayer } from "../src/features/directory/map-layer";
import { DRAVYA_CLEAN_MAP_STYLE } from "../src/features/directory/map-style";

describe("Territory / Live Route map layer", () => {
  it("defaults to hybrid satellite and only styles the standard road layer", () => {
    assert.equal(DEFAULT_MAP_LAYER, "hybrid");
    assert.equal(nextMapLayer("hybrid"), "standard");
    assert.equal(nextMapLayer("standard"), "hybrid");
    assert.deepEqual(mapStyleFor("hybrid"), [], "satellite imagery is never repainted by the clean style");
    assert.deepEqual(mapStyleFor("standard"), DRAVYA_CLEAN_MAP_STYLE);
  });
});

describe("Territory Map name pills", () => {
  it("always names a small territory; a crowded one only once zoomed in", () => {
    assert.equal(showNameLabels(1, NAME_LABEL_ALWAYS_MAX_PINS), true);
    assert.equal(showNameLabels(1, NAME_LABEL_ALWAYS_MAX_PINS + 1), false);
    assert.equal(showNameLabels(NAME_LABEL_MAX_LATITUDE_DELTA, 300), true);
  });

  it("labels a shared Main Gate with its doctor count", () => {
    assert.equal(mapPinLabel({ title: "Dr. Anita Rao", doctorCount: 1 }), "Dr. Anita Rao");
    assert.equal(mapPinLabel({ title: "City Care Hospital", doctorCount: 3 }), "City Care Hospital · 3");
  });
});
