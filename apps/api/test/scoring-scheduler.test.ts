import "./support/quiet.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DbClient } from "../src/db/types.ts";
import {
  nextScoreRecomputeAt,
  runGuardedScoreRecompute,
  SCORING_ADVISORY_LOCK_KEY,
  scoreSchedulerEnabled,
  startDailyScoreRecompute,
  type ScoreSchedulerLog,
} from "../src/services/scoring-scheduler.ts";

const silent: ScoreSchedulerLog = { info() {}, error() {} };

const at = (iso: string) => new Date(iso);

describe("daily 02:00 IST score recompute", () => {
  it("is enabled outside tests and disabled when NODE_ENV is test", () => {
    assert.equal(scoreSchedulerEnabled("development"), true);
    assert.equal(scoreSchedulerEnabled("production"), true);
    assert.equal(scoreSchedulerEnabled(undefined), true);
    assert.equal(scoreSchedulerEnabled("test"), false);
  });

  it("schedules the next 02:00 Asia/Kolkata, which is 20:30 UTC the previous calendar day", () => {
    assert.equal(nextScoreRecomputeAt(at("2026-12-15T01:59:59.999+05:30")).toISOString(), "2026-12-14T20:30:00.000Z");
    assert.equal(nextScoreRecomputeAt(at("2026-12-14T20:29:00.000Z")).toISOString(), "2026-12-14T20:30:00.000Z");
    assert.equal(nextScoreRecomputeAt(at("2026-12-15T02:00:00.000+05:30")).toISOString(), "2026-12-15T20:30:00.000Z");
    assert.equal(nextScoreRecomputeAt(at("2026-12-14T20:30:00.000Z")).toISOString(), "2026-12-15T20:30:00.000Z");
    assert.equal(nextScoreRecomputeAt(at("2026-12-15T18:45:00+05:30")).toISOString(), "2026-12-15T20:30:00.000Z");
    assert.equal(nextScoreRecomputeAt(at("2026-12-31T23:00:00+05:30")).toISOString(), "2026-12-31T20:30:00.000Z");
    assert.equal(nextScoreRecomputeAt(at("2026-01-31T03:00:00+05:30")).toISOString(), "2026-01-31T20:30:00.000Z");
  });

  it("arms one timer for that instant and stop() clears it", () => {
    let scheduled = 0;
    let cleared = 0;
    let handle: unknown;
    const scheduler = startDailyScoreRecompute({
      nodeEnv: "development",
      now: () => at("2026-12-14T20:29:00.000Z"),
      connectLock: async () => {
        throw new Error("the timer has not fired");
      },
      recompute: async () => undefined,
      logger: silent,
      schedule: (_run, delayMs) => {
        scheduled += 1;
        assert.equal(delayMs, 60_000);
        handle = { delayMs };
        return handle;
      },
      cancel: (timer) => {
        cleared += 1;
        assert.equal(timer, handle);
      },
    });
    assert.equal(scheduled, 1);
    scheduler.stop();
    scheduler.stop();
    assert.equal(cleared, 1);
  });

  it("does not arm a timer when NODE_ENV is test", () => {
    let scheduled = 0;
    const scheduler = startDailyScoreRecompute({
      nodeEnv: "test",
      connectLock: async () => {
        throw new Error("tests do not connect");
      },
      recompute: async () => undefined,
      logger: silent,
      schedule: () => {
        scheduled += 1;
        return 1;
      },
    });
    scheduler.stop();
    assert.equal(scheduled, 0);
  });

  describe("advisory lock", () => {
    const harness = (locked: boolean) => {
      const calls: Array<{ text: string; params?: readonly unknown[] }> = [];
      const releases: Array<boolean | undefined> = [];
      let recomputes = 0;
      const client: DbClient = {
        async query<R extends object = Record<string, unknown>>(text: string, params?: readonly unknown[]) {
          calls.push({ text, params });
          if (text.includes("pg_try_advisory_lock")) return { rows: [{ locked }] as unknown as R[], rowCount: 1 };
          return { rows: [] as R[], rowCount: 0 };
        },
        release(destroy) {
          releases.push(destroy);
        },
      };
      return {
        calls,
        releases,
        connect: async () => client,
        recompute: async () => {
          recomputes += 1;
        },
        recomputes: () => recomputes,
      };
    };

    it("skips the rebuild when another instance holds pg_try_advisory_lock", async () => {
      const lock = harness(false);
      const outcome = await runGuardedScoreRecompute(lock.connect, lock.recompute);
      assert.equal(outcome, "skipped");
      assert.equal(lock.recomputes(), 0);
      const attempt = lock.calls.find((call) => call.text.includes("pg_try_advisory_lock"));
      assert.ok(attempt);
      assert.deepEqual(attempt?.params, [SCORING_ADVISORY_LOCK_KEY]);
      assert.equal(lock.calls.some((call) => call.text.includes("pg_advisory_unlock")), false);
      assert.deepEqual(lock.releases, [false]);
    });

    it("runs once and unlocks when the lock is acquired", async () => {
      const lock = harness(true);
      const outcome = await runGuardedScoreRecompute(lock.connect, lock.recompute);
      assert.equal(outcome, "ran");
      assert.equal(lock.recomputes(), 1);
      const unlock = lock.calls.filter((call) => call.text.includes("pg_advisory_unlock"));
      assert.equal(unlock.length, 1);
      assert.deepEqual(unlock[0]?.params, [SCORING_ADVISORY_LOCK_KEY]);
      assert.deepEqual(lock.releases, [false]);
    });

    it("unlocks and drops the session when the rebuild throws", async () => {
      const lock = harness(true);
      await assert.rejects(
        runGuardedScoreRecompute(lock.connect, async () => {
          await lock.recompute();
          throw new Error("rebuild failed");
        }),
        /rebuild failed/,
      );
      assert.equal(lock.calls.filter((call) => call.text.includes("pg_advisory_unlock")).length, 1);
      assert.deepEqual(lock.releases, [true]);
    });
  });
});
