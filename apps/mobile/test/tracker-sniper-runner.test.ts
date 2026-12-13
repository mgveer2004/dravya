import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { SNIPER_MESSAGES } from "../src/features/tracker/sniper";
import { runSniperPingForEntity, SniperAbortedError, type SniperRuntime } from "../src/features/tracker/sniper-runner";
import { plan, stop } from "./support/home-fixtures";
import { BASE, createTrackerSim, doctorAt, north } from "./support/tracker-fixtures";
import { createFakeLocation, drain } from "./support/tracker-hardware";

const TIMEOUT_MS = 10_000;

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => {
  mock.timers.reset();
});

/** Front Door doctor at BASE; the MR stood at the door (sharp 8m fix) and the 60s dwell unlocked, so a watermark exists. */
function unlockedAtDoor() {
  const doctor = doctorAt(BASE);
  const sim = createTrackerSim(plan([stop(1, [doctor]), stop(2, [doctorAt(north(4000))])]));
  sim.ping(north(10), { accuracyM: 8 });
  sim.advance(60);
  sim.tick();
  const location = createFakeLocation();
  const runtime: SniperRuntime = {
    location: location.adapter,
    readTracking: async () => ({ state: sim.state, config: sim.config }),
  };
  const pinId = sim.pinIdOf(doctor.id);
  assert.equal(sim.state.pins[pinId]?.dwellUnlocked, true);
  assert.ok(sim.state.pins[pinId]?.watermark);
  return { sim, doctor, pinId, location: location.fake, runtime };
}

/** Starts the run and waits until its GPS listener is registered. */
async function start(ctx: ReturnType<typeof unlockedAtDoor>, signal?: AbortSignal) {
  const run = runSniperPingForEntity(ctx.runtime, ctx.pinId, ctx.doctor.id, { signal });
  let settled = false;
  run.then(
    () => (settled = true),
    () => (settled = true),
  );
  await drain();
  return { run, isSettled: () => settled };
}

describe("runSniperPingForEntity", () => {
  it("returns ON_SITE the instant a sharp fix inside 50m arrives (after 1s, not 10s) and releases the listener", async () => {
    const ctx = unlockedAtDoor();
    const { run } = await start(ctx);
    assert.equal(ctx.location.watchers.size, 1);

    mock.timers.tick(1000);
    ctx.location.emit(ctx.sim.fix(north(12), { accuracyM: 6 }));
    const result = await run;

    assert.equal(result.evaluation.mode, "ON_SITE");
    assert.equal(result.evaluation.distanceM !== null && Math.round(result.evaluation.distanceM), 12);
    assert.equal(result.fix?.accuracyM, 6);
    assert.equal(ctx.location.watchers.size, 0);
    assert.equal(ctx.location.calls.removed, 1);
  });

  it("hard-blocks a sharp fix more than 50m away even though a valid watermark exists", async () => {
    const ctx = unlockedAtDoor();
    const { run } = await start(ctx);
    mock.timers.tick(1000);
    ctx.location.emit(ctx.sim.fix(north(80), { accuracyM: 5 }));
    const result = await run;

    assert.equal(result.evaluation.allowed, false);
    assert.ok(!result.evaluation.allowed);
    assert.equal(result.evaluation.code, "TOO_FAR");
    assert.equal(result.evaluation.reason, "You must be at the clinic/chemist to submit. Please return to the doorstep.");
    assert.equal(ctx.location.watchers.size, 0);
  });

  it("with dead GPS waits the full 10s, then submits via the valid watermark", async () => {
    const ctx = unlockedAtDoor();
    const { run, isSettled } = await start(ctx);

    mock.timers.tick(TIMEOUT_MS - 1);
    await drain();
    assert.equal(isSettled(), false, "still listening at 9.999s");
    assert.equal(ctx.location.watchers.size, 1);

    mock.timers.tick(1);
    const result = await run;
    assert.equal(result.evaluation.mode, "SUBMITTED_VIA_WATERMARK");
    assert.equal(result.fix, null);
    assert.equal(result.evaluation.allowed && result.evaluation.watermark?.accuracyM, 8);
    assert.equal(ctx.location.watchers.size, 0);
  });

  it("with dead GPS and an expired watermark, hard-blocks with the exact Master Guide message", async () => {
    const ctx = unlockedAtDoor();
    ctx.sim.ping(north(150), { accuracyM: 9 });
    assert.equal(ctx.sim.state.pins[ctx.pinId]?.watermark, null, "a sharp fix past 100m wiped the Front Door watermark");
    ctx.sim.ping(north(20), { accuracyM: 60 });

    const { run } = await start(ctx);
    mock.timers.tick(TIMEOUT_MS);
    const result = await run;
    assert.ok(!result.evaluation.allowed);
    assert.equal(result.evaluation.code, "WATERMARK_EXPIRED");
    assert.equal(result.evaluation.reason, "Watermark expired because you left the area. Please return to the clinic doorstep to submit.");
    assert.equal(ctx.location.watchers.size, 0);
  });

  it("keeps the best weak fix until the timeout and falls back to the watermark with it", async () => {
    const ctx = unlockedAtDoor();
    const { run, isSettled } = await start(ctx);
    ctx.location.emit(ctx.sim.fix(north(30), { accuracyM: 45 }));
    ctx.location.emit(ctx.sim.fix(north(25), { accuracyM: 28 }));
    ctx.location.emit(ctx.sim.fix(north(40), { accuracyM: 60 }));
    await drain();
    assert.equal(isSettled(), false, "weak fixes never end the wait");

    mock.timers.tick(TIMEOUT_MS);
    const result = await run;
    assert.equal(result.evaluation.mode, "SUBMITTED_VIA_WATERMARK");
    assert.equal(result.fix?.accuracyM, 28);
    assert.equal(ctx.location.watchers.size, 0);
  });

  it("fails immediately on a mocked fix, even a sharp one at the door", async () => {
    const ctx = unlockedAtDoor();
    const { run } = await start(ctx);
    ctx.location.emit(ctx.sim.fix(north(5), { accuracyM: 3, mocked: true }));
    const result = await run;
    assert.ok(!result.evaluation.allowed);
    assert.equal(result.evaluation.code, "MOCK_LOCATION");
    assert.equal(result.evaluation.reason, SNIPER_MESSAGES.MOCK_LOCATION);
    assert.equal(ctx.location.watchers.size, 0);
  });

  it("releases a fix delivered synchronously while the watch is being registered", async () => {
    const ctx = unlockedAtDoor();
    ctx.location.immediateFix = ctx.sim.fix(north(8), { accuracyM: 4 });
    const result = await runSniperPingForEntity(ctx.runtime, ctx.pinId, ctx.doctor.id);
    assert.equal(result.evaluation.mode, "ON_SITE");
    assert.equal(ctx.location.watchers.size, 0);
    assert.equal(ctx.location.calls.removed, 1);
  });

  it("treats a GPS watch that cannot start as no fix (the watermark decides)", async () => {
    const ctx = unlockedAtDoor();
    ctx.location.failWatch = true;
    const result = await runSniperPingForEntity(ctx.runtime, ctx.pinId, ctx.doctor.id);
    assert.equal(result.evaluation.mode, "SUBMITTED_VIA_WATERMARK");
    assert.equal(ctx.location.watchers.size, 0);
  });

  it("aborting (navigating away) rejects with SniperAbortedError and never leaks the listener", async () => {
    const ctx = unlockedAtDoor();
    const controller = new AbortController();
    const { run } = await start(ctx, controller.signal);
    assert.equal(ctx.location.watchers.size, 1);
    controller.abort();
    await assert.rejects(run, SniperAbortedError);
    assert.equal(ctx.location.watchers.size, 0);

    const already = new AbortController();
    already.abort();
    await assert.rejects(runSniperPingForEntity(ctx.runtime, ctx.pinId, ctx.doctor.id, { signal: already.signal }), SniperAbortedError);
    assert.equal(ctx.location.calls.watch, 1, "an already-aborted run never starts GPS");
  });

  it("never starts GPS for a dwell-locked form, a finished visit or an entity on another pin", async () => {
    const doctor = doctorAt(BASE);
    const sim = createTrackerSim(plan([stop(1, [doctor])]));
    sim.ping(north(10));
    const location = createFakeLocation();
    const runtime: SniperRuntime = { location: location.adapter, readTracking: async () => ({ state: sim.state, config: sim.config }) };
    const pinId = sim.pinIdOf(doctor.id);

    const locked = await runSniperPingForEntity(runtime, pinId, doctor.id);
    assert.ok(!locked.evaluation.allowed);
    assert.equal(locked.evaluation.code, "DWELL_LOCKED");

    const wrongPin = await runSniperPingForEntity(runtime, "CHEMIST:elsewhere", doctor.id);
    assert.ok(!wrongPin.evaluation.allowed);
    assert.equal(wrongPin.evaluation.code, "NOT_ACTIVE");

    sim.advance(60);
    sim.tick();
    sim.resolve(doctor.id, "DID_NOT_MEET");
    const finished = await runSniperPingForEntity(runtime, pinId, doctor.id);
    assert.ok(!finished.evaluation.allowed);
    assert.equal(finished.evaluation.code, "NOT_ACTIVE");

    assert.equal(location.fake.calls.watch, 0);
  });
});
