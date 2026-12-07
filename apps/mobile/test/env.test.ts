import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveApiBaseUrl } from "../src/config/env";

describe("resolveApiBaseUrl", () => {
  it("accepts https in release builds and strips trailing slashes", () => {
    assert.equal(resolveApiBaseUrl("https://api.dravya.in/", false), "https://api.dravya.in");
  });

  it("rejects http in release builds, even for LAN hosts", () => {
    assert.throws(() => resolveApiBaseUrl("http://192.168.1.10:4000", false), /https/);
  });

  it("allows http only for localhost / emulator / private LAN in dev builds", () => {
    for (const url of ["http://localhost:4000", "http://127.0.0.1:4000", "http://10.0.2.2:4000", "http://192.168.1.10:4000", "http://172.20.1.5:4000", "http://10.1.2.3"]) {
      assert.equal(resolveApiBaseUrl(url, true), url);
    }
    assert.throws(() => resolveApiBaseUrl("http://api.example.com", true), /private LAN/);
    assert.throws(() => resolveApiBaseUrl("http://172.32.0.1", true), /private LAN/);
  });

  it("rejects missing or malformed values", () => {
    assert.throws(() => resolveApiBaseUrl(undefined, true), /not set/);
    assert.throws(() => resolveApiBaseUrl("ftp://x", true), /valid/);
  });
});
