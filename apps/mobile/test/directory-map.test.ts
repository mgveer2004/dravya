import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDirectoryEntries } from "../src/features/directory/entries";
import { resolveMapProvider } from "../src/features/directory/map-config";
import { buildMapPins, computeMapRegion, PIN_COLORS } from "../src/features/directory/map-pins";
import { DRAVYA_CLEAN_MAP_STYLE, HIDDEN_FEATURE_TYPES } from "../src/features/directory/map-style";
import { chemist, doctor } from "./support/directory-fixtures";

const visibilityOf = (featureType: string): string | undefined =>
  DRAVYA_CLEAN_MAP_STYLE.find((rule) => rule.featureType === featureType && rule.elementType === undefined)?.stylers.find((s) => "visibility" in s)?.visibility as string | undefined;

describe("DRAVYA_CLEAN_MAP_STYLE", () => {
  it("hides every third-party business / institution layer and transit", () => {
    for (const feature of ["poi.business", "poi.medical", "poi.attraction", "poi.place_of_worship", "poi.school", "poi.sports_complex", "transit"]) {
      assert.equal(visibilityOf(feature), "off", `${feature} must be off`);
      assert.ok((HIDDEN_FEATURE_TYPES as readonly string[]).includes(feature));
    }
  });

  it("keeps neighborhood and locality names, roads and landscape visible", () => {
    for (const feature of ["administrative.neighborhood", "administrative.locality", "road", "landscape"]) {
      const rules = DRAVYA_CLEAN_MAP_STYLE.filter((rule) => rule.featureType === feature);
      assert.ok(rules.length > 0, `${feature} is styled`);
      assert.ok(rules.some((rule) => rule.stylers.some((s) => s.visibility === "on")), `${feature} stays visible`);
    }
    assert.equal(DRAVYA_CLEAN_MAP_STYLE.some((rule) => rule.featureType === "administrative.neighborhood" && rule.stylers.some((s) => s.visibility === "off")), false);
  });
});

describe("map provider", () => {
  it("uses Google tiles on Android when the key was baked in, and never mounts a keyless Android map", () => {
    assert.deepEqual(resolveMapProvider("android", { android: true, ios: false }), { available: true, provider: "google" });
    assert.deepEqual(resolveMapProvider("android", { android: false, ios: true }), { available: false });
  });

  it("uses Google tiles on iOS only with a Google iOS key, otherwise Apple Maps", () => {
    assert.deepEqual(resolveMapProvider("ios", { android: false, ios: true }), { available: true, provider: "google" });
    assert.deepEqual(resolveMapProvider("ios", { android: true, ios: false }), { available: true, provider: undefined });
  });
});

describe("map pins", () => {
  const front = doctor({ name: "Dr. Front", latitude: 12.91, longitude: 77.51 });
  const gateA = doctor({ name: "Dr. Gate A", facilityType: "MAIN_GATE", facilityName: "Lotus Hospital", latitude: 12.95, longitude: 77.55 });
  const gateB = doctor({ name: "Dr. Gate B", facilityType: "MAIN_GATE", facilityName: "Lotus Hospital", latitude: 12.95, longitude: 77.55 });
  const pendingDoc = doctor({ name: "Dr. Pending", status: "PENDING_APPROVAL", isPending: true, latitude: 12.99, longitude: 77.6 });
  const rx = chemist({ name: "Sri Sai Medicals", linkedDoctorId: front.id, linkedDoctorName: front.name, latitude: 12.911, longitude: 77.511 });
  const lone = chemist({ name: "Green Cross", latitude: 13.0, longitude: 77.62 });
  const pins = buildMapPins(buildDirectoryEntries([front, gateA, gateB, pendingDoc], [rx, lone]));
  const pin = (title: string) => pins.find((p) => p.title === title)!;

  it("colours Front Door gold, Main Gate crimson, chemists indigo and pending amber", () => {
    assert.equal(pin("Dr. Front").color, PIN_COLORS.FRONT_DOOR);
    assert.equal(pin("Lotus Hospital").color, PIN_COLORS.MAIN_GATE);
    assert.equal(pin("Green Cross").color, PIN_COLORS.CHEMIST);
    assert.equal(pin("Dr. Pending").color, PIN_COLORS.PENDING);
    assert.deepEqual([PIN_COLORS.FRONT_DOOR, PIN_COLORS.MAIN_GATE, PIN_COLORS.CHEMIST, PIN_COLORS.PENDING], ["#D4A426", "#C83E32", "#3655B3", "#D97706"]);
  });

  it("merges doctors on one hospital fix into a single pin with the doctor count", () => {
    assert.equal(pins.filter((p) => p.kind === "MAIN_GATE").length, 1);
    assert.equal(pin("Lotus Hospital").doctorCount, 2);
  });

  it("describes the linked partner for the preview card", () => {
    assert.equal(pin("Sri Sai Medicals").linkedLabel, "Linked to Dr. Front");
    assert.equal(pin("Dr. Front").linkedLabel, "Linked to Sri Sai Medicals");
    assert.equal(pin("Green Cross").linkedLabel, null);
    assert.deepEqual(pin("Sri Sai Medicals").target, { type: "chemist", id: rx.id });
  });

  it("fits the camera to every pin with padding", () => {
    const region = computeMapRegion(pins);
    assert.ok(region.latitudeDelta >= 13.0 - 12.91);
    assert.ok(region.longitudeDelta >= 77.62 - 77.51);
    assert.ok(Math.abs(region.latitude - (12.91 + 13.0) / 2) < 1e-9);
  });

  it("never zooms tighter than the minimum for a single pin", () => {
    const region = computeMapRegion([{ latitude: 12.9, longitude: 77.5 }]);
    assert.ok(region.latitudeDelta >= 0.01 && region.longitudeDelta >= 0.01);
  });

  it("falls back to the device fix, then Bengaluru, when there are no pins", () => {
    assert.deepEqual(computeMapRegion([], { latitude: 19.07, longitude: 72.87 }).latitude, 19.07);
    const bengaluru = computeMapRegion([]);
    assert.ok(Math.abs(bengaluru.latitude - 12.9716) < 1e-6 && Math.abs(bengaluru.longitude - 77.5946) < 1e-6);
  });
});
