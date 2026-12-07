import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getBatteryGuideForDevice, type BatteryOem } from "../src/permissions/battery-oem";

const cases: [manufacturer: string | null, brand: string | null, expected: BatteryOem][] = [
  ["Xiaomi", "Xiaomi", "XIAOMI"],
  ["Xiaomi", "Redmi", "XIAOMI"],
  ["XIAOMI", "POCO", "XIAOMI"],
  [null, "redmi", "XIAOMI"],
  ["vivo", "vivo", "VIVO"],
  ["vivo", "iQOO", "VIVO"],
  ["VIVO", null, "VIVO"],
  ["OPPO", "OPPO", "OPPO_FAMILY"],
  ["realme", "Realme", "OPPO_FAMILY"],
  ["OnePlus", "OnePlus", "OPPO_FAMILY"],
  ["oneplus", null, "OPPO_FAMILY"],
  ["samsung", "samsung", "SAMSUNG"],
  ["SAMSUNG", "Samsung", "SAMSUNG"],
  ["Google", "google", "GENERIC"],
  ["motorola", "motorola", "GENERIC"],
  ["Nothing", "Nothing", "GENERIC"],
  [null, null, "GENERIC"],
  ["", "", "GENERIC"],
];

describe("getBatteryGuideForDevice", () => {
  for (const [manufacturer, brand, expected] of cases) {
    it(`${String(manufacturer)} / ${String(brand)} → ${expected}`, () => {
      const guide = getBatteryGuideForDevice(manufacturer, brand);
      assert.equal(guide.oem, expected);
      assert.equal(guide.steps.length, 2);
    });
  }

  it("gives OEM-specific instructions", () => {
    const text = (m: string) => JSON.stringify(getBatteryGuideForDevice(m, m).steps);
    assert.match(text("Xiaomi"), /Autostart/);
    assert.match(text("Xiaomi"), /No restrictions/);
    assert.match(text("vivo"), /High background power|high background power/i);
    assert.match(text("OPPO"), /Allow background activity/);
    assert.match(text("OPPO"), /auto launch/i);
    assert.match(text("samsung"), /Unrestricted/);
    assert.match(text("Pixel"), /App battery usage/);
  });
});
