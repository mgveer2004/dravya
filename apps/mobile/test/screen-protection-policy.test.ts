import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveScreenProtectionMode } from "../src/security/screen-protection-policy";

describe("resolveScreenProtectionMode", () => {
  it("enforces protection when not in dev", () => {
    assert.equal(resolveScreenProtectionMode(true, false), "enforce");
  });

  it("bypasses protection in dev", () => {
    assert.equal(resolveScreenProtectionMode(true, true), "dev-bypass");
  });

  it("stays off when the caller did not request protection", () => {
    assert.equal(resolveScreenProtectionMode(false, false), "off");
    assert.equal(resolveScreenProtectionMode(false, true), "off");
  });
});
