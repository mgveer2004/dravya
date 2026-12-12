import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createScreenProtection, isActivityUnavailableError } from "../src/security/screen-capture-guard";

const ACTIVITY_MESSAGE =
  "Call to function 'ExpoScreenCapture.allowScreenCapture' has been rejected. -> Caused by: The current activity is no longer available";

describe("isActivityUnavailableError", () => {
  it("recognises the Android lifecycle rejection in any casing / shape", () => {
    assert.equal(isActivityUnavailableError(new Error(ACTIVITY_MESSAGE)), true);
    assert.equal(isActivityUnavailableError("The current Activity is no longer available"), true);
    assert.equal(isActivityUnavailableError({ message: "activity is no longer available" }), true);
  });

  it("does not swallow unrelated errors", () => {
    assert.equal(isActivityUnavailableError(new Error("boom")), false);
    assert.equal(isActivityUnavailableError(undefined), false);
    assert.equal(isActivityUnavailableError(42), false);
  });
});

describe("createScreenProtection", () => {
  it("calls prevent with the key and resolves", async () => {
    const calls: string[] = [];
    const p = createScreenProtection({ prevent: async (k) => void calls.push(`prevent:${k}`), allow: async (k) => void calls.push(`allow:${k}`) }, "k");
    await p.enable();
    await p.disable();
    assert.deepEqual(calls, ["prevent:k", "allow:k"]);
  });

  it("ignores 'activity no longer available' on cleanup without reporting", async () => {
    const reported: unknown[] = [];
    const p = createScreenProtection(
      { prevent: async () => undefined, allow: async () => Promise.reject(new Error(ACTIVITY_MESSAGE)) },
      "k",
      (e) => reported.push(e),
    );
    await assert.doesNotReject(p.disable());
    assert.equal(reported.length, 0);
  });

  it("reports (but never rejects on) unexpected failures", async () => {
    const reported: unknown[] = [];
    const p = createScreenProtection(
      { prevent: async () => Promise.reject(new Error("native crash")), allow: async () => undefined },
      "k",
      (e) => reported.push(e),
    );
    await assert.doesNotReject(p.enable());
    assert.equal(reported.length, 1);
  });

  it("catches synchronous throws from the native bridge", async () => {
    const p = createScreenProtection(
      {
        prevent: () => {
          throw new Error("The current activity is no longer available");
        },
        allow: async () => undefined,
      },
      "k",
    );
    await assert.doesNotReject(p.enable());
  });
});
