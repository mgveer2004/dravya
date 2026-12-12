import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPinOnAnchor, MAX_PIN_ANCHOR_OFFSET_METERS } from "@dravya/shared";
import { evaluatePinFix, MAX_PIN_ACCURACY_METERS, weakSignalMessage } from "../src/features/directory/gps-pin";
import { DEFAULT_PREVIEW_MAP_TYPE, livePinFields, PREVIEW_MAP_TYPE_OPTIONS, previewRegion, verifiedPinLabel } from "../src/features/directory/live-pin";

const fix = (accuracy: number | null, latitude = 12.97, longitude = 77.59) => ({ latitude, longitude, accuracy });

describe("<= 20 m GPS pin validation", () => {
  it("locks the pin at 20 m or better and returns the verified label", () => {
    const result = evaluatePinFix(fix(8.4));
    assert.ok(result.ok);
    assert.deepEqual(result.pin, { latitude: 12.97, longitude: 77.59, accuracyMeters: 8.4 });
    assert.equal(result.label, "GPS Verified · 8m");
  });

  it("accepts exactly 20 m and rejects anything above", () => {
    assert.equal(MAX_PIN_ACCURACY_METERS, 20);
    assert.equal(evaluatePinFix(fix(20)).ok, true);
    const weak = evaluatePinFix(fix(20.1));
    assert.ok(!weak.ok);
    assert.equal(weak.reason, "TOO_WEAK");
  });

  it("blocks with the exact spec warning including the measured accuracy", () => {
    const weak = evaluatePinFix(fix(35.6));
    assert.ok(!weak.ok);
    assert.equal(
      weak.message,
      "GPS signal too weak (Accuracy: 36m). To prevent future visit check-in errors, please step outside, move closer to a doorway, window, or open area with a clear view of the sky, and try again.",
    );
    assert.equal(weakSignalMessage(null).startsWith("GPS signal too weak (Accuracy: unknown)."), true);
  });

  it("treats a missing, negative or non-finite accuracy as too weak", () => {
    for (const accuracy of [null, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = evaluatePinFix(fix(accuracy));
      assert.ok(!result.ok && result.reason === "TOO_WEAK", String(accuracy));
    }
  });

  it("reports an unavailable location when there is no fix or non-finite coordinates", () => {
    for (const bad of [null, fix(5, Number.NaN, 77.5), fix(5, 12.9, Number.POSITIVE_INFINITY)]) {
      const result = evaluatePinFix(bad);
      assert.ok(!result.ok && result.reason === "UNAVAILABLE");
    }
  });

  it("rejects a fix outside India even when accurate", () => {
    const result = evaluatePinFix(fix(5, 51.5, -0.12));
    assert.ok(!result.ok && result.reason === "OUT_OF_RANGE");
  });

  it("rejects an accurate fix from a mock-location provider", () => {
    const result = evaluatePinFix({ ...fix(3), mocked: true });
    assert.ok(!result.ok && result.reason === "MOCKED");
  });

  it("stamps the device fix time as capturedAt when the fix carries one", () => {
    const result = evaluatePinFix({ ...fix(6), timestamp: Date.UTC(2026, 11, 10, 5, 30) });
    assert.ok(result.ok);
    assert.equal(result.pin.capturedAt, "2026-12-10T05:30:00.000Z");
  });
});

describe("direct live GPS pin drop (read-only preview, Re-lock Live GPS, zero dragging)", () => {
  const lock = (latitude: number, longitude: number, accuracy: number) => {
    const result = evaluatePinFix({ latitude, longitude, accuracy, timestamp: Date.UTC(2026, 11, 11, 4, 0) });
    assert.ok(result.ok);
    return result.pin;
  };

  it("sends the locked fix as both the pin and the anchor, untouched", () => {
    const pin = lock(12.9712345, 77.5945678, 11.2);
    const fields = livePinFields(pin);
    assert.deepEqual(fields, {
      latitude: 12.9712345,
      longitude: 77.5945678,
      pin_accuracy_meters: 11.2,
      pin_captured_at: "2026-12-11T04:00:00.000Z",
      gps_anchor_lat: 12.9712345,
      gps_anchor_lng: 77.5945678,
      gps_accuracy_meters: 11.2,
    });
    assert.equal(isPinOnAnchor({ latitude: fields.gps_anchor_lat, longitude: fields.gps_anchor_lng }, fields), true);
    assert.equal(MAX_PIN_ANCHOR_OFFSET_METERS, 0.5);
  });

  it("Re-lock Live GPS replaces the pin with the fresh fix; nothing of the old pin survives", () => {
    const first = livePinFields(lock(12.97, 77.59, 18));
    const relocked = livePinFields(lock(12.97021, 77.59007, 6));
    assert.equal(relocked.latitude, 12.97021);
    assert.equal(relocked.gps_anchor_lat, 12.97021);
    assert.equal(relocked.gps_accuracy_meters, 6);
    assert.notEqual(relocked.latitude, first.latitude);
  });

  it("labels the verified pill and frames a read-only street-level preview on the pin", () => {
    assert.equal(verifiedPinLabel({ accuracyMeters: 7.6 }), "GPS Verified · 8m");
    assert.deepEqual(previewRegion({ latitude: 12.97, longitude: 77.59 }), { latitude: 12.97, longitude: 77.59, latitudeDelta: 0.0012, longitudeDelta: 0.0012 });
  });

  it("opens the preview on hybrid satellite imagery with a Satellite | Map toggle", () => {
    assert.equal(DEFAULT_PREVIEW_MAP_TYPE, "hybrid");
    assert.deepEqual(
      PREVIEW_MAP_TYPE_OPTIONS.map((option) => [option.label, option.value]),
      [
        ["Satellite", "hybrid"],
        ["Map", "standard"],
      ],
    );
  });
});
