import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { guardedProfileOpener, profileHref } from "../src/features/directory/profile-route";
import { createPressGate, SINGLE_PRESS_COOLDOWN_MS } from "../src/utils/press-gate";

/** A controllable clock so the cooldown is tested without sleeping. */
function clock(start = 1_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe("single-press gate (anti-double-tap)", () => {
  it("runs a rapid double tap (< 500 ms apart) exactly once", () => {
    const time = clock();
    const gate = createPressGate({ now: time.now });
    let calls = 0;
    assert.equal(gate.run(() => calls++), true);
    time.advance(120);
    assert.equal(gate.run(() => calls++), false);
    time.advance(SINGLE_PRESS_COOLDOWN_MS - 121);
    assert.equal(gate.run(() => calls++), false, "still inside the 500 ms window");
    assert.equal(calls, 1);
  });

  it("two taps delivered in the same instant still run once", () => {
    const gate = createPressGate({ now: () => 5_000 });
    let calls = 0;
    gate.run(() => calls++);
    gate.run(() => calls++);
    assert.equal(calls, 1);
  });

  it("opens again once the 500 ms cooldown has passed", () => {
    const time = clock();
    const gate = createPressGate({ now: time.now });
    let calls = 0;
    gate.run(() => calls++);
    time.advance(SINGLE_PRESS_COOLDOWN_MS);
    assert.equal(gate.isLocked(), false);
    gate.run(() => calls++);
    assert.equal(calls, 2);
  });

  it("stays locked while an async action (submit / save draft) is in flight, then cools down", async () => {
    const time = clock();
    const gate = createPressGate({ now: time.now });
    let release!: () => void;
    let calls = 0;
    gate.run(() => {
      calls++;
      return new Promise<void>((resolve) => (release = resolve));
    });
    time.advance(5_000);
    assert.equal(gate.run(() => calls++), false, "a slow submit outlives the cooldown and still blocks");
    release();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(gate.isLocked(), true, "the cooldown restarts when the action settles");
    time.advance(SINGLE_PRESS_COOLDOWN_MS);
    assert.equal(gate.run(() => calls++), true);
    assert.equal(calls, 2);
  });

  it("a rejected action releases the gate too", async () => {
    const time = clock();
    const gate = createPressGate({ now: time.now });
    gate.run(() => Promise.reject(new Error("offline")));
    await new Promise((resolve) => setImmediate(resolve));
    time.advance(SINGLE_PRESS_COOLDOWN_MS);
    assert.equal(gate.isLocked(), false);
  });
});

describe("guarded profile navigation", () => {
  it("a double tap on a card pushes the profile screen strictly once", () => {
    const time = clock();
    const pushed: unknown[] = [];
    const open = guardedProfileOpener((href) => pushed.push(href), createPressGate({ now: time.now }));
    open({ type: "doctor", id: "d1" });
    time.advance(80);
    open({ type: "doctor", id: "d1" });
    assert.deepEqual(pushed, [profileHref({ type: "doctor", id: "d1" })]);
  });

  it("two different cards tapped together still push only the first", () => {
    const time = clock();
    const pushed: unknown[] = [];
    const open = guardedProfileOpener((href) => pushed.push(href), createPressGate({ now: time.now }));
    open({ type: "doctor", id: "d1" });
    open({ type: "chemist", id: "c9" });
    assert.equal(pushed.length, 1);
    time.advance(SINGLE_PRESS_COOLDOWN_MS);
    open({ type: "chemist", id: "c9" });
    assert.deepEqual(pushed[1], profileHref({ type: "chemist", id: "c9" }));
  });
});
