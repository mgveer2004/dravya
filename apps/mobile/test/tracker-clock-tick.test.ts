import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_TRACKER_CONFIG } from "../src/features/tracker/config";
import type { SqlDatabase } from "../src/storage/sql";
import { plan, stop } from "./support/home-fixtures";
import { BASE, doctorAt, north, typesOf } from "./support/tracker-fixtures";
import { createRuntimeHarness, freshTrackerDb } from "./support/tracker-hardware";

const DWELL = DEFAULT_TRACKER_CONFIG.doorstepDwellSec;

/** Counts SQLCipher transactions and tracker_state writes, the work a 1-second tick used to repeat blindly. */
function countingDb(db: SqlDatabase) {
  const counts = { transactions: 0, trackerWrites: 0 };
  const wrapped: SqlDatabase = {
    execAsync: (source) => {
      if (source.startsWith("BEGIN")) counts.transactions += 1;
      return db.execAsync(source);
    },
    runAsync: (source, params) => {
      if (/tracker_state/.test(source)) counts.trackerWrites += 1;
      return db.runAsync(source, params);
    },
    getAllAsync: (source, params) => db.getAllAsync(source, params),
    getFirstAsync: (source, params) => db.getFirstAsync(source, params),
  };
  return { wrapped, counts };
}

async function arrivedAtDoor() {
  const { wrapped, counts } = countingDb(await freshTrackerDb());
  const h = await createRuntimeHarness({ db: wrapped });
  await h.runtime.startRoute(plan([stop(1, [doctorAt(BASE)]), stop(2, [doctorAt(north(5000))])]));
  await h.runtime.handleLocationPing(h.clock.fix(north(10)));
  let publishes = 0;
  h.runtime.subscribe(() => {
    publishes += 1;
  });
  const reset = () => {
    counts.transactions = 0;
    counts.trackerWrites = 0;
    publishes = 0;
  };
  return { h, counts, published: () => publishes, reset };
}

describe("Modal Hub clock tick", () => {
  it("a tick where nothing came due writes nothing to SQLCipher and publishes nothing", async () => {
    const { h, counts, published, reset } = await arrivedAtDoor();
    const before = (await h.runtime.readTracking()).state;
    reset();

    for (let second = 1; second < DWELL; second += 1) {
      h.clock.advance(1);
      await h.runtime.handleClockTick();
    }

    assert.equal(counts.trackerWrites, 0);
    assert.equal(counts.transactions, 0);
    assert.equal(published(), 0);
    assert.deepEqual((await h.runtime.readTracking()).state, before, "the persisted route is untouched");
  });

  it("the tick that unlocks the doorstep commits once and publishes DWELL_UNLOCKED with the full elapsed time", async () => {
    const { h, counts, published, reset } = await arrivedAtDoor();
    const startElapsed = (await h.runtime.readTracking()).state!.clock.elapsedMs;
    reset();

    for (let second = 1; second <= DWELL; second += 1) {
      h.clock.advance(1);
      await h.runtime.handleClockTick();
    }

    assert.equal(counts.transactions, 1);
    assert.equal(counts.trackerWrites, 1);
    assert.equal(published(), 1);
    assert.deepEqual(typesOf(h.runtime.getSnapshot().lastEvents), ["DWELL_UNLOCKED"]);
    const state = (await h.runtime.readTracking()).state;
    assert.equal(state!.clock.elapsedMs - startElapsed, DWELL * 1000, "skipped ticks lose no time");
  });
});
